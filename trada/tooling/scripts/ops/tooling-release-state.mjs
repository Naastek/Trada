#!/usr/bin/env node

import { createHash, randomBytes } from 'node:crypto'
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { validateInventory } from './frontend-release-plan.mjs'

const SHA = /^[0-9a-f]{40}$/
const ENTRY = /^(100644|100755):([0-9a-f]{40})$/
const STATE_VERSION = 1

function fail(message) { throw new Error(`Tooling release state: ${message}`) }

function pathEntryExists(filename) {
  try { lstatSync(filename); return true }
  catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

function plainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function exactKeys(value, expected) {
  const actual = Object.keys(value).sort()
  const wanted = [...expected].sort()
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index])
}

function safePath(value) {
  return typeof value === 'string' && value.length > 0 && !value.includes('\\') && !value.includes('\0')
    && !value.startsWith('/') && value.split('/').every((part) => part && part !== '.' && part !== '..')
}

/**
 * Retired tooling paths still present in older production runtime inventories or
 * persisted tooling-source*.json states.
 * Retirement condition: remove once production runtime and retained tooling
 * states no longer reference commits containing these files.
 */
const RETIRED_TOOLING_PATHS = new Set([
  'trada/tooling/scripts/ops/stoka-projection-lock.py',
])

/** The only source files a tools-only release may overlay. */
export function isToolingPath(sourcePath) {
  if (!safePath(sourcePath)) return false
  if (sourcePath === 'trada/tooling/scripts/ops/release-coverage.json') return true
  // This Python verifier executes in the production controller and must be
  // covered by the same reviewed tooling receipt as its shell caller.
  if (sourcePath === 'trada/tooling/scripts/ops/prebuilt-container-bundle.py') return true
  return /^(?:trada\/tooling\/scripts\/ops|scripts\/ops)\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:mjs|sh)$/.test(sourcePath)
    || /^(?:trada\/tooling\/scripts\/release|scripts\/release)\/[A-Za-z0-9][A-Za-z0-9._-]*\.mjs$/.test(sourcePath)
}

function isAllowedToolingPath(sourcePath, { allowRetired = false } = {}) {
  return isToolingPath(sourcePath) || (allowRetired && RETIRED_TOOLING_PATHS.has(sourcePath))
}

function readRegularJson(filename, label) {
  let stat
  try { stat = lstatSync(filename) } catch (error) { fail(`${label} is unavailable: ${error.message}`) }
  if (!stat.isFile() || stat.isSymbolicLink()) fail(`${label} must be a regular non-symlink file`)
  try { return JSON.parse(readFileSync(filename, 'utf8')) }
  catch (error) { fail(`${label} is invalid JSON: ${error.message}`) }
}

function realDirectory(value, label) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || path.normalize(value) !== value || value === '/') fail(`${label} must be an absolute normalized path`)
  let stat
  try { stat = lstatSync(value) } catch (error) { fail(`${label} is unavailable: ${error.message}`) }
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail(`${label} must be a real directory`)
  const actual = realpathSync(value)
  if (actual !== value) fail(`${label} is not immutable because a parent is symlinked`)
  return actual
}

function releaseLayout(deployRoot, runtimeRoot, candidateRoot = null) {
  const deploy = realDirectory(deployRoot, 'deploy root')
  const releases = path.join(deploy, 'releases')
  if (!pathEntryExists(releases) || realDirectory(releases, 'releases root') !== releases) fail('deploy root has no real releases directory')
  const validateRelease = (root, label) => {
    const actual = realDirectory(root, label)
    if (path.dirname(actual) !== releases || !/^[A-Za-z0-9._-]+$/.test(path.basename(actual))) fail(`${label} is outside the immutable releases directory`)
    return actual
  }
  return { deploy, releases, runtime: validateRelease(runtimeRoot, 'runtime release'), ...(candidateRoot ? { candidate: validateRelease(candidateRoot, 'candidate release') } : {}) }
}

function releaseFromRuntime(runtimeRoot) {
  const runtime = realDirectory(runtimeRoot, 'runtime release')
  const releases = path.dirname(runtime)
  if (path.basename(releases) !== 'releases') fail('runtime release is not in a releases directory')
  const deploy = path.dirname(releases)
  releaseLayout(deploy, runtime)
  return { deploy, runtime }
}

function releaseIdentity(root, label) {
  const inventory = validateInventory(readRegularJson(path.join(root, '.trada-source.json'), `${label} source inventory`))
  const release = readRegularJson(path.join(root, '.trada-release.json'), `${label} release identity`)
  if (!SHA.test(release.source?.commit) || release.source.commit !== inventory.commit || release.source.dirty !== false) fail(`${label} must have a clean full-SHA source identity matching its inventory`)
  return { inventory, release }
}

function assertNoSymlinkAncestors(root, sourcePath) {
  const parts = sourcePath.split('/')
  let current = root
  for (const part of parts) {
    current = path.join(current, part)
    let stat
    try { stat = lstatSync(current) } catch (error) { fail(`tooling source file is missing: ${sourcePath}`) }
    if (stat.isSymbolicLink()) fail(`tooling source file has a symbolic-link component: ${sourcePath}`)
  }
  if (realpathSync(current) !== current || !current.startsWith(`${root}/`)) fail(`tooling source file leaves its release root: ${sourcePath}`)
  return current
}

function gitBlob(bytes) {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
}

function verifyToolFile(root, sourcePath, entry, options = {}) {
  if (!isAllowedToolingPath(sourcePath, options) || typeof entry !== 'string' || !ENTRY.test(entry)) fail(`invalid tooling source entry: ${sourcePath}`)
  const [, mode, blob] = ENTRY.exec(entry)
  const filename = assertNoSymlinkAncestors(root, sourcePath)
  const stat = lstatSync(filename)
  if (!stat.isFile()) fail(`tooling source path is not a regular file: ${sourcePath}`)
  const actualMode = stat.mode & 0o111 ? '100755' : '100644'
  if (actualMode !== mode) fail(`tooling source mode differs from inventory: ${sourcePath}`)
  if (gitBlob(readFileSync(filename)) !== blob) fail(`tooling source content differs from inventory: ${sourcePath}`)
}

function toolingEntries(inventory, options = {}) {
  return Object.fromEntries(Object.entries(inventory.files).filter(([sourcePath]) => isAllowedToolingPath(sourcePath, options)))
}

function validateStateFilePath(stateFile, deployRoot, { previous = false } = {}) {
  if (typeof stateFile !== 'string' || !path.isAbsolute(stateFile) || path.normalize(stateFile) !== stateFile) fail('state file must be an absolute normalized path')
  const expected = path.join(deployRoot, previous ? 'tooling-source.previous.json' : 'tooling-source.json')
  if (stateFile !== expected) fail(`tooling state file must be deployRoot/${path.basename(expected)}`)
  if (pathEntryExists(stateFile)) {
    const stat = lstatSync(stateFile)
    if (!stat.isFile() || stat.isSymbolicLink()) fail('tooling state file must be a regular non-symlink file')
  }
}

function validateState(stateFile, runtimeRoot, options = {}) {
  const { deploy, runtime } = releaseFromRuntime(runtimeRoot)
  validateStateFilePath(stateFile, deploy, options)
  const state = readRegularJson(stateFile, 'tooling state')
  if (!plainObject(state) || !exactKeys(state, ['schemaVersion', 'runtimeCommit', 'runtimeRelease', 'toolRoot', 'toolCommit', 'files'])) fail('tooling state has an unexpected shape')
  if (state.schemaVersion !== STATE_VERSION || !SHA.test(state.runtimeCommit) || !/^[A-Za-z0-9._-]+$/.test(state.runtimeRelease)
    || !SHA.test(state.toolCommit) || !plainObject(state.files)) fail('tooling state has invalid identifiers')
  const layout = releaseLayout(deploy, runtime, state.toolRoot)
  const tool = releaseIdentity(layout.candidate, 'retained tooling release')
  if (tool.inventory.commit !== state.toolCommit) fail('tooling state commit differs from retained tooling release')
  const currentTools = toolingEntries(tool.inventory, { allowRetired: true })
  const nonNull = Object.create(null)
  for (const [sourcePath, entry] of Object.entries(state.files)) {
    if (!isAllowedToolingPath(sourcePath, { allowRetired: true }) || (entry !== null && (typeof entry !== 'string' || !ENTRY.test(entry)))) fail(`tooling state has an invalid file mapping: ${sourcePath}`)
    if (entry === null) {
      const filename = path.join(layout.candidate, sourcePath)
      try { lstatSync(filename); fail(`deleted tooling source still exists: ${sourcePath}`) }
      catch (error) { if (!String(error.message).startsWith('Tooling release state:')) { if (error.code !== 'ENOENT') throw error } else throw error }
    } else {
      nonNull[sourcePath] = entry
      if (currentTools[sourcePath] !== entry) fail(`tooling state file mapping differs from retained release: ${sourcePath}`)
      verifyToolFile(layout.candidate, sourcePath, entry, { allowRetired: true })
    }
  }
  if (JSON.stringify(nonNull) !== JSON.stringify(currentTools)) fail('tooling state does not describe every retained tooling source file')
  const runtimeIdentity = releaseIdentity(layout.runtime, 'runtime release')
  return { deploy, runtime: layout.runtime, runtimeIdentity, toolRoot: layout.candidate, toolInventory: tool.inventory, state }
}

function atomicJson(file, value) {
  const parent = path.dirname(file)
  const temporary = path.join(parent, `.${path.basename(file)}.tmp-${process.pid}-${randomBytes(8).toString('hex')}`)
  let fd
  try {
    fd = openSync(temporary, 'wx', 0o600)
    writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`)
    fsyncSync(fd)
    closeSync(fd)
    fd = null
    renameSync(temporary, file)
    const directory = openSync(parent, 'r')
    try { fsyncSync(directory) } finally { closeSync(directory) }
  } catch (error) {
    if (fd !== undefined && fd !== null) closeSync(fd)
    try { unlinkSync(temporary) } catch { /* The old state remains authoritative. */ }
    throw error
  }
}

/** Overlay an already-proven tooling release on the supplied business baseline. */
export function applyToolingState(baselineInventory, stateFile, runtimeRoot) {
  const baseline = validateInventory(baselineInventory)
  if (!pathEntryExists(stateFile)) return baseline
  const verified = validateState(stateFile, runtimeRoot)
  const anchorMatches = verified.state.runtimeCommit === verified.runtimeIdentity.inventory.commit
    && verified.state.runtimeRelease === path.basename(verified.runtime)
  if (!anchorMatches) return baseline
  const files = { ...baseline.files }
  for (const [sourcePath, entry] of Object.entries(verified.state.files)) {
    if (entry === null) delete files[sourcePath]
    else files[sourcePath] = entry
  }
  return { ...baseline, files: Object.fromEntries(Object.entries(files).sort(([left], [right]) => left.localeCompare(right))) }
}

/** Persist a verified tooling-only overlay before any production mutation. */
export function commitToolingState(deployRoot, runtimeRoot, candidateRoot, expectedCommit) {
  if (!SHA.test(expectedCommit)) fail('expected commit must be a full lowercase SHA')
  const layout = releaseLayout(deployRoot, runtimeRoot, candidateRoot)
  const stateFile = path.join(layout.deploy, 'tooling-source.json')
  validateStateFilePath(stateFile, layout.deploy)
  const runtime = releaseIdentity(layout.runtime, 'runtime release')
  const candidate = releaseIdentity(layout.candidate, 'candidate release')
  if (candidate.inventory.commit !== expectedCommit) fail('candidate source identity does not match expected commit')
  const candidateTools = toolingEntries(candidate.inventory)
  const runtimeTools = toolingEntries(runtime.inventory, { allowRetired: true })
  for (const [sourcePath, entry] of Object.entries(candidateTools)) verifyToolFile(layout.candidate, sourcePath, entry)
  for (const [sourcePath, entry] of Object.entries(runtimeTools)) verifyToolFile(layout.runtime, sourcePath, entry, { allowRetired: true })
  const files = Object.create(null)
  for (const [sourcePath, entry] of Object.entries(candidateTools)) files[sourcePath] = entry
  for (const sourcePath of Object.keys(runtimeTools)) if (!Object.hasOwn(candidateTools, sourcePath)) files[sourcePath] = null
  // An explicit install also records identical verified tools for a new recovery candidate.
  const state = {
    schemaVersion: STATE_VERSION,
    runtimeCommit: runtime.inventory.commit,
    runtimeRelease: path.basename(layout.runtime),
    toolRoot: layout.candidate,
    toolCommit: candidate.inventory.commit,
    files: Object.fromEntries(Object.entries(files).sort(([left], [right]) => left.localeCompare(right))),
  }
  if (pathEntryExists(stateFile)) {
    const existing = validateState(stateFile, layout.runtime).state
    const existingAnchorMatches = existing.runtimeCommit === runtime.inventory.commit && existing.runtimeRelease === path.basename(layout.runtime)
    if (!existingAnchorMatches) fail('existing tooling state does not anchor to the current runtime release')
    if (existing.toolCommit === state.toolCommit && existing.toolRoot === state.toolRoot && JSON.stringify(existing.files) === JSON.stringify(state.files)) return existing
    const previousFile = path.join(layout.deploy, 'tooling-source.previous.json')
    if (pathEntryExists(previousFile)) validateState(previousFile, layout.runtime, { previous: true })
    // Preserve the current, proven state before changing the active overlay.
    atomicJson(previousFile, existing)
    validateState(previousFile, layout.runtime, { previous: true })
  }
  atomicJson(stateFile, state)
  // Read the persisted state back through the same checker used by the planner.
  const verified = validateState(stateFile, layout.runtime)
  return verified.state
}

/** Return the immutable tooling root that must be retained during cleanup. */
export function retainedToolingRoot(stateFile, runtimeRoot) {
  if (!pathEntryExists(stateFile)) return null
  const verified = validateState(stateFile, runtimeRoot)
  if (verified.state.runtimeCommit !== verified.runtimeIdentity.inventory.commit || verified.state.runtimeRelease !== path.basename(verified.runtime)) return null
  return verified.toolRoot
}

/** Return every current/previous tooling root that cleanup must retain. */
export function retainedToolingRoots(stateFile, runtimeRoot) {
  if (typeof stateFile !== 'string' || !path.isAbsolute(stateFile)) fail('state file must be an absolute path')
  const roots = []
  if (pathEntryExists(stateFile)) {
    const root = retainedToolingRoot(stateFile, runtimeRoot)
    if (root) roots.push(root)
  }
  const previousFile = path.join(path.dirname(stateFile), 'tooling-source.previous.json')
  if (pathEntryExists(previousFile)) {
    const verified = validateState(previousFile, runtimeRoot, { previous: true })
    if (verified.state.runtimeCommit === verified.runtimeIdentity.inventory.commit && verified.state.runtimeRelease === path.basename(verified.runtime)) roots.push(verified.toolRoot)
  }
  return [...new Set(roots)]
}

export function proveToolingState(deployRoot, runtimeRoot, expectedCommit) {
  if (!SHA.test(expectedCommit)) fail('expected commit must be a full lowercase SHA')
  const layout = releaseLayout(deployRoot, runtimeRoot)
  const stateFile = path.join(layout.deploy, 'tooling-source.json')
  const root = retainedToolingRoot(stateFile, layout.runtime)
  if (!root) fail('tooling state does not anchor to the current runtime release')
  const state = readRegularJson(stateFile, 'tooling state')
  if (state.toolCommit !== expectedCommit) fail('tooling state does not match expected commit')
  return state
}

/** Atomically restore the immediately previous verified tooling overlay. */
export function rollbackToolingState(deployRoot, runtimeRoot, expectedCurrentCommit) {
  if (!SHA.test(expectedCurrentCommit)) fail('expected current tooling commit must be a full lowercase SHA')
  const layout = releaseLayout(deployRoot, runtimeRoot)
  const currentFile = path.join(layout.deploy, 'tooling-source.json')
  const previousFile = path.join(layout.deploy, 'tooling-source.previous.json')
  if (!pathEntryExists(currentFile) || !pathEntryExists(previousFile)) fail('tooling rollback requires current and previous verified states')
  const current = validateState(currentFile, layout.runtime)
  const previous = validateState(previousFile, layout.runtime, { previous: true })
  for (const entry of [current, previous]) {
    if (entry.state.runtimeCommit !== entry.runtimeIdentity.inventory.commit || entry.state.runtimeRelease !== path.basename(entry.runtime)) fail('tooling rollback state does not anchor to the current runtime release')
  }
  if (current.state.toolCommit !== expectedCurrentCommit) fail('current tooling state does not match the expected tooling commit')
  // Publish the state being replaced as the next rollback target first. If the
  // second atomic rename fails, the active state has not changed.
  atomicJson(previousFile, current.state)
  validateState(previousFile, layout.runtime, { previous: true })
  atomicJson(currentFile, previous.state)
  const restored = validateState(currentFile, layout.runtime).state
  if (restored.toolCommit !== previous.state.toolCommit) fail('tooling rollback did not publish the expected previous state')
  return restored
}

function main(argv) {
  const [command, ...values] = argv
  if (command === 'commit' && values.length === 4) console.log(JSON.stringify(commitToolingState(...values), null, 2))
  else if (command === 'apply' && values.length === 3) console.log(JSON.stringify(applyToolingState(readRegularJson(values[0], 'baseline inventory'), values[1], values[2]), null, 2))
  else if (command === 'proof' && values.length === 3) console.log(JSON.stringify(proveToolingState(...values), null, 2))
  else if (command === 'rollback' && values.length === 3) console.log(JSON.stringify(rollbackToolingState(...values), null, 2))
  else if (command === 'retained' && values.length === 2) {
    const root = retainedToolingRoot(...values)
    if (root) console.log(root)
  } else fail('usage: tooling-release-state.mjs <commit deployRoot runtimeRoot candidateRoot expectedSHA | apply baselineInventory stateFile runtimeRoot | proof deployRoot runtimeRoot expectedSHA | rollback deployRoot runtimeRoot expectedCurrentSHA | retained stateFile runtimeRoot>')
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try { main(process.argv.slice(2)) }
  catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1 }
}
