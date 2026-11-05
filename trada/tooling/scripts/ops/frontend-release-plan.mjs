#!/usr/bin/env node

import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const INVENTORY_SCHEMA_VERSION = 1

const SHA_PATTERN = /^[0-9a-f]{40}$/
const FILE_ENTRY_PATTERN = /^(100644|100755|120000):([0-9a-f]{40})$/

function fail(message) {
  throw new Error(`Frontend release plan: ${message}`)
}

function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function hasExactKeys(value, keys) {
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  return actual.length === expected.length && actual.every((key, index) => key === expected[index])
}

function validRepositoryPath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0') || value.includes('\\') || value.startsWith('/')) return false
  return value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
}

function normalizeRepositoryPath(value, label) {
  if (!validRepositoryPath(value)) fail(`${label} is not a safe repository-relative path`)
  return value
}

function sha256(contents) {
  return `sha256:${createHash('sha256').update(contents).digest('hex')}`
}

function git(repoRoot, args, { encoding = 'utf8' } = {}) {
  const result = spawnSync('git', ['-C', repoRoot, ...args], { encoding, maxBuffer: 64 * 1024 * 1024 })
  if (result.error) fail(`git ${args.join(' ')} failed: ${result.error.message}`)
  if (result.status !== 0) {
    const detail = String(result.stderr || result.stdout || '').trim()
    fail(`git ${args.join(' ')} failed${detail ? `: ${detail}` : ''}`)
  }
  return result.stdout
}

function verifiedCommit(repoRoot, commit) {
  if (!SHA_PATTERN.test(commit)) fail('confirmed commit must be a 40-character lowercase SHA')
  const resolved = String(git(repoRoot, ['rev-parse', '--verify', `${commit}^{commit}`])).trim()
  if (resolved !== commit) fail('confirmed commit does not resolve exactly to the supplied SHA')
  return resolved
}

function verifiedReadableFile(filename, label) {
  if (typeof filename !== 'string' || filename.length === 0) fail(`${label} path is required`)
  const absolute = resolve(filename)
  let stat
  try {
    stat = lstatSync(absolute)
  } catch (error) {
    fail(`cannot inspect ${label}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!stat.isFile() || stat.isSymbolicLink()) fail(`${label} must be a regular file`)
  return absolute
}

function verifiedRepositoryRoot(repoRoot) {
  if (typeof repoRoot !== 'string' || repoRoot.length === 0 || !isAbsolute(repoRoot)) fail('repository root must be an absolute path')
  const absolute = resolve(repoRoot)
  let stat
  try {
    stat = lstatSync(absolute)
  } catch (error) {
    fail(`cannot inspect repository root: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail('repository root must be a non-symlink directory')
  return absolute
}

function parseLsTree(buffer) {
  const files = Object.create(null)
  for (const entry of buffer.toString('utf8').split('\0')) {
    if (!entry) continue
    const match = /^(100644|100755|120000) blob ([0-9a-f]{40})\t(.+)$/.exec(entry)
    if (!match) fail('git tree contained an unsupported mode, object type, or object hash')
    const [, mode, blob, sourcePath] = match
    const path = normalizeRepositoryPath(sourcePath, 'git tree path')
    if (Object.hasOwn(files, path)) fail(`git tree contains duplicate path ${path}`)
    files[path] = `${mode}:${blob}`
  }
  if (Object.keys(files).length === 0) fail('git tree contains no files')
  return Object.fromEntries(Object.entries(files).sort(([left], [right]) => left.localeCompare(right)))
}

/** Create a content-free, source-tree identity snapshot for a confirmed commit. */
export function createInventory(repoRoot, confirmedSHA, nginxConfig) {
  const root = verifiedRepositoryRoot(repoRoot)
  const commit = verifiedCommit(root, confirmedSHA)
  const nginxPath = verifiedReadableFile(nginxConfig, 'Nginx config')
  const files = parseLsTree(git(root, ['ls-tree', '-r', '-z', commit, '--'], { encoding: 'buffer' }))
  return {
    schemaVersion: INVENTORY_SCHEMA_VERSION,
    commit,
    files,
    nginxHash: sha256(readFileSync(nginxPath)),
  }
}

/** Validate an untrusted inventory before it may select a fast release path. */
export function validateInventory(value) {
  if (!isPlainObject(value) || !hasExactKeys(value, ['schemaVersion', 'commit', 'files', 'nginxHash'])) {
    fail('inventory must contain exactly schemaVersion, commit, files, and nginxHash')
  }
  if (value.schemaVersion !== INVENTORY_SCHEMA_VERSION) fail(`inventory schemaVersion must be ${INVENTORY_SCHEMA_VERSION}`)
  if (!SHA_PATTERN.test(value.commit)) fail('inventory commit must be a 40-character lowercase SHA')
  if (typeof value.nginxHash !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(value.nginxHash)) fail('inventory nginxHash is invalid')
  if (!isPlainObject(value.files)) fail('inventory files must be an object')

  const files = Object.create(null)
  for (const [sourcePath, entry] of Object.entries(value.files)) {
    const path = normalizeRepositoryPath(sourcePath, 'inventory path')
    if (typeof entry !== 'string' || !FILE_ENTRY_PATTERN.test(entry)) fail(`inventory entry for ${path} is invalid`)
    files[path] = entry
  }
  if (Object.keys(files).length === 0) fail('inventory files must not be empty')

  return {
    schemaVersion: INVENTORY_SCHEMA_VERSION,
    commit: value.commit,
    files: Object.fromEntries(Object.entries(files).sort(([left], [right]) => left.localeCompare(right))),
    nginxHash: value.nginxHash,
  }
}

function readJson(filename, label) {
  const absolute = verifiedReadableFile(filename, label)
  try {
    return JSON.parse(readFileSync(absolute, 'utf8'))
  } catch (error) {
    fail(`cannot parse ${label}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function writeInventory(filename, inventory) {
  if (typeof filename !== 'string' || filename.length === 0 || !isAbsolute(filename)) fail('inventory output path must be absolute')
  const output = resolve(filename)
  let parent
  try {
    parent = lstatSync(dirname(output))
  } catch (error) {
    fail(`cannot inspect inventory output directory: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!parent.isDirectory() || parent.isSymbolicLink()) fail('inventory output directory must be a non-symlink directory')
  if (relative(dirname(output), output).startsWith('..')) fail('inventory output path is invalid')
  if (existsSync(output) && lstatSync(output).isSymbolicLink()) fail('inventory output path must not be a symbolic link')
  writeFileSync(output, `${JSON.stringify(inventory)}\n`, { encoding: 'utf8', mode: 0o600 })
}

function runCli(argv) {
  const [command, ...args] = argv
  if (command === 'inventory' && args.length === 4) {
    const [repoRoot, confirmedSHA, nginxConfig, output] = args
    writeInventory(output, createInventory(repoRoot, confirmedSHA, nginxConfig))
    return
  }
  if (command === 'commit' && args.length === 1) {
    const inventory = validateInventory(readJson(args[0], 'inventory'))
    process.stdout.write(`${inventory.commit}\n`)
    return
  }
  fail('usage: frontend-release-plan.mjs inventory <repoRoot> <confirmedSHA> <nginxConfig> <output> | commit <inventory>')
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    runCli(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
