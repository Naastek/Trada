#!/usr/bin/env node

import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

export const RELEASE_METADATA_FILENAME = '.trada-release.json'
export const RELEASE_METADATA_SCHEMA_VERSION = 1

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const DEFAULT_REPO_ROOT = resolve(dirname(SCRIPT_PATH), '../../../..')
const POLICY_PATH = 'trada/foundation/shared/releaseVersionPolicy.json'
const APP_MANIFEST_PATH = 'trada/foundation/shared/src/app-manifest.json'
const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
function fail(message) { throw new Error(`Release metadata: ${message}`) }
function isObject(value) { return typeof value === 'object' && value !== null && !Array.isArray(value) }
function normalizeRepoPath(path) { return path.replaceAll('\\', '/').replace(/^\.\//, '') }
function pathMatches(path, prefix) {
  const normalizedPrefix = normalizeRepoPath(prefix)
  return normalizedPrefix.endsWith('/') ? path.startsWith(normalizedPrefix) : path === normalizedPrefix
}
function readJson(path, label) {
  try { return JSON.parse(readFileSync(path, 'utf8')) }
  catch (error) { fail(`cannot read ${label} at ${path}: ${error instanceof Error ? error.message : String(error)}`) }
}
function git(repoRoot, args, options = {}) {
  const result = spawnSync('git', ['-C', repoRoot, ...args], {
    encoding: options.encoding ?? 'utf8', input: options.input, maxBuffer: 64 * 1024 * 1024,
  })
  if (result.error && options.allowMissing && result.error.code === 'ENOENT') return { status: 127, stdout: '', stderr: '' }
  if (result.error) fail(`git ${args.join(' ')} failed: ${result.error.message}`)
  if (result.status !== 0 && !options.allowFailure) {
    const detail = String(result.stderr || result.stdout || '').trim()
    fail(`git ${args.join(' ')} failed${detail ? `: ${detail}` : ''}`)
  }
  return result
}
function gitText(repoRoot, args, options = {}) { return String(git(repoRoot, args, options).stdout ?? '').trim() }

/** Map repository paths to runtime Apps. Shared modules affect only their declared consumers. */
export function classifyReleasePaths(paths, { apps, policy }) {
  const appKeys = apps.map((app) => app.key)
  const appKeySet = new Set(appKeys)
  const affected = new Set()
  const ignoredPaths = policy.ignoredPaths ?? []
  const allAppsPaths = policy.allAppsPaths ?? []
  const sharedPaths = policy.sharedPaths ?? {}
  const appPaths = policy.appPaths ?? {}
  for (const path of [...new Set(paths.map(normalizeRepoPath).filter(Boolean))]) {
    if (isNonRuntimePath(path)) continue
    if (ignoredPaths.some((prefix) => pathMatches(path, prefix))) continue
    // Most-specific matching rule wins: a scoped sharedPaths entry (e.g. a
    // single file or sub-directory under trada/design-system/ or
    // packages/trada-core-db/) takes precedence over coarser allAppsPaths or
    // parent sharedPaths prefixes.
    let bestShared = null
    for (const [prefix, targetApps] of Object.entries(sharedPaths)) {
      if (!pathMatches(path, prefix)) continue
      const specificity = normalizeRepoPath(prefix).length
      if (!bestShared || specificity > bestShared.specificity) {
        bestShared = { specificity, targetApps }
      }
    }
    let bestAllApps = -1
    for (const prefix of allAppsPaths) {
      if (!pathMatches(path, prefix)) continue
      const specificity = normalizeRepoPath(prefix).length
      if (specificity > bestAllApps) bestAllApps = specificity
    }
    if (bestShared && bestShared.specificity > bestAllApps) {
      for (const targetKey of bestShared.targetApps) {
        if (appKeySet.has(targetKey)) affected.add(targetKey)
      }
      continue
    }
    if (bestAllApps >= 0) {
      for (const appKey of appKeys) affected.add(appKey)
      continue
    }
    for (const app of apps) {
      const prefixes = [`${normalizeRepoPath(app.frontend.workspace)}/`, `${normalizeRepoPath(app.backend.workspace)}/`,
        ...((appPaths[app.key] ?? []).map(normalizeRepoPath))]
      if (prefixes.some((prefix) => pathMatches(path, prefix))) affected.add(app.key)
    }
  }
  return appKeys.filter((appKey) => affected.has(appKey))
}

function isNonRuntimePath(path) {
  return /\.(?:md|mdx)$/i.test(path) ||
    /(?:^|\/)(?:test|tests|__tests__|__mocks__|__snapshots__)(?:\/|$)/.test(path) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path) ||
    /(?:^|\/)(?:vitest|playwright|eslint)\.config\./.test(path)
}

function sha256(value) { return createHash('sha256').update(value).digest('hex') }
function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue)
  if (!isObject(value)) return value
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]))
}
function stableStringify(value) { return JSON.stringify(stableValue(value)) }
function withIntegrity(payload) { return { ...payload, integrity: `sha256:${sha256(stableStringify(payload))}` } }

function isIgnoredWorkingTreePath(path) {
  const normalized = normalizeRepoPath(path).replace(/\/+$/, '')
  return normalized === RELEASE_METADATA_FILENAME
    || normalized === '.ai-memory'
    || normalized.startsWith('.ai-memory/')
}

function workingTreeState(repoRoot) {
  const status = git(repoRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { encoding: 'buffer' }).stdout
  if (!status || status.length === 0) return { dirty: false, paths: [], workingTreeHash: null }
  const trackedText = gitText(repoRoot, ['diff', '--name-only', '-z', 'HEAD', '--'])
  const untrackedText = gitText(repoRoot, ['ls-files', '--others', '--exclude-standard', '-z'])
  const tracked = trackedText ? trackedText.split('\0').filter(Boolean) : []
  const untracked = untrackedText ? untrackedText.split('\0').filter(Boolean) : []
  const paths = [...new Set([...tracked, ...untracked])].filter((path) => !isIgnoredWorkingTreePath(path)).sort()
  if (paths.length === 0) return { dirty: false, paths: [], workingTreeHash: null }
  const hash = createHash('sha256')
  hash.update(git(repoRoot, ['diff', '--binary', 'HEAD', '--', '.', `:(top,exclude)${RELEASE_METADATA_FILENAME}`, ':(top,exclude).ai-memory'], { encoding: 'buffer' }).stdout ?? Buffer.alloc(0))
  for (const path of untracked.filter((entry) => paths.includes(entry)).sort()) {
    const absolutePath = join(repoRoot, path)
    const stat = lstatSync(absolutePath)
    hash.update(`\0${normalizeRepoPath(path)}\0${stat.mode}\0`)
    if (stat.isSymbolicLink()) hash.update(readlinkSync(absolutePath))
    else if (stat.isFile()) hash.update(readFileSync(absolutePath))
  }
  return { dirty: true, paths, workingTreeHash: sha256(hash.digest()) }
}
function readRuntimeApps(root) {
  const manifest = readJson(join(root, APP_MANIFEST_PATH), 'App manifest')
  const apps = manifest.apps?.filter(app => app.runtimeEnabled)
  if (!apps?.length) fail('App manifest has no runtime-enabled Apps')
  return apps
}
/** Determine semantic version bump level from one or more Conventional Commit messages. */
export function classifyCommitBump(messages) {
  let level = 'patch'
  for (const raw of messages) {
    const message = String(raw ?? '').trim()
    if (!message) continue
    const subject = message.split(/\r?\n/, 1)[0] ?? ''
    if (/^[a-z][a-z0-9-]*(?:\([^)]*\))?!:/i.test(subject) || /^BREAKING[ -]CHANGE:/m.test(message)) {
      return 'major'
    }
    if (/^feat(?:\([^)]*\))?:/i.test(subject)) level = 'minor'
  }
  return level
}

/** Advance a semantic version X.Y.Z by major, minor (resetting patch to 0), or patch. */
export function bumpVersion(version, level = 'patch') {
  if (!SEMVER_PATTERN.test(version)) fail('invalid baseline version')
  const [major, minor, patch] = version.split('.').map(Number)
  if (level === 'major') return `${major + 1}.0.0`
  if (level === 'minor') return `${major}.${minor + 1}.0`
  if (level === 'patch') return `${major}.${minor}.${patch + 1}`
  fail(`unknown version bump level: ${level}`)
}

function resolveCommitBump(repoRoot, change) {
  const raw = gitText(repoRoot, ['log', '--format=%s%n%b%x1e', `${change}^1..${change}`])
  const messages = raw.split('\x1e').map((entry) => entry.trim()).filter(Boolean)
  return classifyCommitBump(messages)
}

function resolveFromGit({ repoRoot, revision, includeWorkingTree }) {
  const commit = gitText(repoRoot, ['rev-parse', '--verify', `${revision}^{commit}`])
  const working = includeWorkingTree && revision === 'HEAD'
  const policy = working ? readJson(join(repoRoot, POLICY_PATH), 'version identity baseline')
    : JSON.parse(gitText(repoRoot, ['show', `${commit}:${POLICY_PATH}`]))
  const apps = working ? readRuntimeApps(repoRoot)
    : JSON.parse(gitText(repoRoot, ['show', `${commit}:${APP_MANIFEST_PATH}`])).apps.filter(app => app.runtimeEnabled)
  if (git(repoRoot, ['merge-base', '--is-ancestor', policy.baselineCommit, commit], { allowFailure: true }).status !== 0) {
    fail('version identity baseline must be an ancestor of the target')
  }
  let tradaVersion = policy.trada.version
  if (!SEMVER_PATTERN.test(tradaVersion)) fail('invalid baseline version')
  const versions = Object.fromEntries(apps.map(app => {
    const baselineApp = policy.apps[app.key]
    if (!baselineApp || !SEMVER_PATTERN.test(baselineApp.version)) fail(`invalid baseline version for ${app.key}`)
    return [app.key, { ...baselineApp }]
  }))
  const commits = gitText(repoRoot, ['rev-list', '--first-parent', '--reverse', `${policy.baselineCommit}..${commit}`]).split(/\r?\n/).filter(Boolean)
  for (const change of commits) {
    const paths = gitText(repoRoot, ['diff', '--name-only', `${change}^`, change]).split(/\r?\n/).filter(Boolean)
    const affected = classifyReleasePaths(paths, { apps, policy })
    if (!affected.length) continue
    const level = resolveCommitBump(repoRoot, change)
    const at = gitText(repoRoot, ['show', '-s', '--format=%cI', change])
    tradaVersion = bumpVersion(tradaVersion, level)
    for (const key of affected) {
      versions[key] = { version: bumpVersion(versions[key].version, level), lastChangedCommit: change, lastChangedAt: at }
    }
  }
  const committedAt = gitText(repoRoot, ['show', '-s', '--format=%cI', commit])
  const worktree = includeWorkingTree && revision === 'HEAD' ? workingTreeState(repoRoot) : { dirty: false, workingTreeHash: null }
  return withIntegrity({ schemaVersion: RELEASE_METADATA_SCHEMA_VERSION, generatedAt: committedAt,
    source: { kind: worktree.dirty ? 'development' : 'git', commit, shortCommit: commit.slice(0, 8), committedAt,
      dirty: worktree.dirty, workingTreeHash: worktree.workingTreeHash },
    trada: { version: tradaVersion }, apps: versions })
}
function assertMetadataShape(metadata, appKeys) {
  if (!isObject(metadata) || metadata.schemaVersion !== RELEASE_METADATA_SCHEMA_VERSION) fail(`metadata must use schema version ${RELEASE_METADATA_SCHEMA_VERSION}`)
  if (!isObject(metadata.source) || typeof metadata.source.commit !== 'string' || !/^[0-9a-f]{40}$/.test(metadata.source.commit)) fail('metadata source must contain a full Git commit')
  if (typeof metadata.source.dirty !== 'boolean' || typeof metadata.source.committedAt !== 'string') fail('metadata source must contain dirty and committedAt fields')
  if (!isObject(metadata.trada) || typeof metadata.trada.version !== 'string' || !SEMVER_PATTERN.test(metadata.trada.version)) fail('metadata Trada version must be semantic version X.Y.Z')
  if (!isObject(metadata.apps)) fail('metadata apps are missing')
  if (Object.keys(metadata.apps).sort().join('\0') !== [...appKeys].sort().join('\0')) fail('metadata App keys do not match the runtime-enabled App manifest')
  for (const key of appKeys) if (!isObject(metadata.apps[key]) || !SEMVER_PATTERN.test(metadata.apps[key].version)) fail(`metadata version for ${key} must be semantic version X.Y.Z`)
  if (typeof metadata.integrity !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(metadata.integrity)) fail('metadata integrity is missing or invalid')
  const { integrity, ...payload } = metadata
  if (integrity !== `sha256:${sha256(stableStringify(payload))}`) fail('metadata integrity check failed')
}
export function validateReleaseMetadata(metadata, { repoRoot = DEFAULT_REPO_ROOT, expectedRevision } = {}) {
  const root = resolve(repoRoot)
  assertMetadataShape(metadata, readRuntimeApps(root).map((app) => app.key))
  if (expectedRevision && metadata.source.commit !== expectedRevision) fail(`metadata commit ${metadata.source.commit} does not match expected revision ${expectedRevision}`)
  if (metadata.source.dirty) fail('archived release metadata cannot describe a dirty working tree')
  return withIntegrity({ schemaVersion: metadata.schemaVersion, generatedAt: metadata.generatedAt, source: metadata.source, trada: metadata.trada, apps: metadata.apps })
}
export function loadArchivedReleaseMetadata({ repoRoot = DEFAULT_REPO_ROOT, expectedRevision,
  metadataPath = join(resolve(repoRoot), RELEASE_METADATA_FILENAME) } = {}) {
  const root = resolve(repoRoot)
  const target = isAbsolute(metadataPath) ? metadataPath : join(root, metadataPath)
  return validateReleaseMetadata(readJson(target, 'archived release metadata'), { repoRoot: root, expectedRevision })
}
export function resolveReleaseMetadata({ repoRoot = DEFAULT_REPO_ROOT, revision = 'HEAD',
  includeWorkingTree = revision === 'HEAD', expectedRevision, metadataPath } = {}) {
  const root = resolve(repoRoot)
  const insideGit = git(root, ['rev-parse', '--is-inside-work-tree'], { allowFailure: true, allowMissing: true }).status === 0
  const metadata = insideGit ? resolveFromGit({ repoRoot: root, revision, includeWorkingTree }) :
    loadArchivedReleaseMetadata({ repoRoot: root, expectedRevision, metadataPath })
  if (expectedRevision && metadata.source.commit !== expectedRevision) fail(`resolved commit ${metadata.source.commit} does not match expected revision ${expectedRevision}`)
  return metadata
}
export function serializeReleaseMetadata(metadata) { return `${JSON.stringify(metadata, null, 2)}\n` }
function writeAtomically(path, contents) {
  mkdirSync(dirname(path), { recursive: true })
  const temporaryPath = `${path}.tmp-${process.pid}`
  writeFileSync(temporaryPath, contents, 'utf8')
  renameSync(temporaryPath, path)
}
function parseArguments(argv) {
  const options = { repoRoot: DEFAULT_REPO_ROOT, revision: 'HEAD', includeWorkingTree: false }
  let writePath = null; let checkPath = null; let printJson = false
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]; const value = argv[index + 1]
    if (argument === '--repo-root' && value) { options.repoRoot = value; index += 1 }
    else if (argument === '--revision' && value) { options.revision = value; index += 1 }
    else if (argument === '--expected-revision' && value) { options.expectedRevision = value; index += 1 }
    else if (argument === '--write' && value) { writePath = value; index += 1 }
    else if (argument === '--check' && value) { checkPath = value; index += 1 }
    else if (argument === '--include-working-tree') options.includeWorkingTree = true
    else if (argument === '--json') printJson = true
    else fail(`unknown or incomplete argument ${argument}`)
  }
  return { options, writePath, checkPath, printJson }
}
function runCli() {
  const { options, writePath, checkPath, printJson } = parseArguments(process.argv.slice(2))
  const metadata = checkPath ? loadArchivedReleaseMetadata({ repoRoot: options.repoRoot,
    expectedRevision: options.expectedRevision, metadataPath: checkPath }) : resolveReleaseMetadata(options)
  if (writePath) {
    const outputPath = isAbsolute(writePath) ? writePath : join(resolve(options.repoRoot), writePath)
    writeAtomically(outputPath, serializeReleaseMetadata(metadata))
  }
  if (printJson || (!writePath && !checkPath)) process.stdout.write(serializeReleaseMetadata(metadata))
}
// Node canonicalizes the module URL, while argv can retain a symlinked temp path.
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(SCRIPT_PATH)) {
  try { runCli() }
  catch (error) { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1 }
}
