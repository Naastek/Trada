import { verifyCandidateFiles } from './verify-candidate-source.mjs'
import { createHash } from 'node:crypto'
import { constants, copyFileSync, readFileSync, writeFileSync, renameSync, readdirSync, lstatSync, realpathSync, existsSync, openSync, fsyncSync, closeSync, unlinkSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { validateInventory } from './frontend-release-plan.mjs'
import { isMigrationOrSeedPath, isRelocatedSource, planAppRelease } from './app-release-plan.mjs'
import { verifyManagedNginxRelease } from './verify-preserved-nginx-locations.mjs'
import { loadReleaseDependencyContext, captureReleaseDependencySources, validateReleaseDependencySources } from './release-dependency-context.mjs'
import { applyToolingState, retainedToolingRoots } from './tooling-release-state.mjs'
import { assertRuntimeConfig, captureBackend, verifyBackendEntries, readBackends, rewriteBackendUnit } from './app-release-runtime.mjs'

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const blobSha1 = (bytes) => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))

function baselineText(roots, file, entry) {
  const [mode, expected] = entry.split(':')
  if (mode !== '100644' && mode !== '100755') return null
  for (const root of roots) {
    try {
      const filePath = path.join(root, file)
      const stat = lstatSync(filePath)
      if (!stat.isFile() || stat.isSymbolicLink()) continue
      const bytes = readFileSync(filePath)
      if (blobSha1(bytes) === expected) return bytes.toString('utf8')
    } catch { /* File not present in this retained root. */ }
  }
  return null
}

/**
 * The server holds the baseline tree, so it proves a migration or seed
 * relocation from the same bytes the release moves instead of trusting the
 * planner that produced the receipt. Only files whose significant lines all
 * exist in the baseline App workspace qualify.
 */
export function relocatedMigrationPaths(candidateRoot, baselineRoots, baseline, candidate, manifest) {
  const relocated = []
  for (const [sourcePath, entry] of Object.entries(candidate.files)) {
    if (baseline.files[sourcePath] === entry || !/\.(?:ts|mjs|js|sql)$/i.test(sourcePath)) continue
    const app = manifest.apps.find((candidateApp) => candidateApp.runtimeEnabled && sourcePath.startsWith(`${candidateApp.backend.workspace}/`))
    if (!app || !isMigrationOrSeedPath(sourcePath, app)) continue
    const [mode, expected] = entry.split(':')
    if (mode !== '100644' && mode !== '100755') continue
    let bytes
    try {
      bytes = readFileSync(path.join(candidateRoot, sourcePath))
    } catch (error) {
      if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'EISDIR'].includes(error?.code)) continue
      throw error
    }
    if (blobSha1(bytes) !== expected) continue
    const baselineTexts = []
    for (const [file, fileEntry] of Object.entries(baseline.files)) {
      if (file === sourcePath || !file.startsWith(`${app.backend.workspace}/`) || !/\.(?:ts|mjs|js|sql)$/i.test(file)) continue
      const text = baselineText(baselineRoots, file, fileEntry)
      if (text !== null) baselineTexts.push(text)
    }
    if (isRelocatedSource(bytes.toString('utf8'), baselineTexts)) relocated.push(sourcePath)
  }
  return relocated
}
export const frontendApps = ['passauth', 'formdesk', 'stoka', 'seal', 'expenses', 'richer', 'calculator', 'folio', 'buttercheck', 'label', 'pacta']
const backendApps = ['formdesk', 'stoka', 'seal', 'expenses', 'richer', 'calculator', 'folio', 'buttercheck', 'label', 'pacta']
const isFrontendApp = (app) => frontendApps.includes(app)
const HASHED_ASSET_BASENAME = /^.+-[A-Za-z0-9_-]{8,}(?:-date-picker)?\.(?:[cm]?js|css|woff2?|ttf|otf|svg|png|jpe?g|webp|gif|ico|wasm|map)$/i
const NON_PUBLIC_STATIC_NAME = /^\.env(?:\.|$)|\.(?:sqlite|pem|key)$|\.test\.[cm]?[jt]sx?$/i

export function isCarryableHashedAsset(relativePath) {
  if (typeof relativePath !== 'string' || !relativePath.startsWith('assets/')) return false
  if (!/^[A-Za-z0-9_./@+-]+$/.test(relativePath)) return false
  const segments = relativePath.split('/')
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.startsWith('.'))) return false
  const basename = segments.at(-1)
  if (NON_PUBLIC_STATIC_NAME.test(basename)) return false
  return HASHED_ASSET_BASENAME.test(basename)
}

function validateRetainedAssetsList(list, artifacts = null) {
  if (!Array.isArray(list)) throw new Error('Invalid retained frontend assets')
  const seen = new Set()
  for (const item of list) {
    if (!isCarryableHashedAsset(item) || seen.has(item)) throw new Error(`Invalid retained frontend asset: ${String(item)}`)
    if (artifacts && !Object.hasOwn(artifacts, item)) throw new Error(`Retained frontend asset missing from live inventory: ${item}`)
    seen.add(item)
  }
  const sorted = [...seen].sort()
  if (JSON.stringify(sorted) !== JSON.stringify(list)) throw new Error('Retained frontend assets must be sorted')
  return sorted
}

export function inventoriesEqual(left, right) {
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object' || Array.isArray(left) || Array.isArray(right)) return false
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key) || left[key] !== right[key]) return false
  }
  return true
}

function validateDigestMap(map, label) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error(`Invalid ${label}`)
  const validated = Object.create(null)
  for (const [relative, digest] of Object.entries(map)) {
    if (typeof relative !== 'string' || !/^[A-Za-z0-9_./@+-]+$/.test(relative) || typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) {
      throw new Error(`Invalid ${label} entry: ${String(relative)}`)
    }
    validated[relative] = digest
  }
  return validated
}

function frontendDistRoot(runtimeRoot, app) {
  const workspace = app === 'passauth' ? 'platform' : app
  return path.join(runtimeRoot, 'frontend', 'apps', workspace, 'dist')
}

function resolvePreviousStaticBaseline(app, stateFile, runtimeRoot) {
  if (!isFrontendApp(app)) throw new Error('Unknown frontend app')
  let runtimeCommit = null
  let runtimeRelease = null
  if (runtimeRoot) {
    if (!path.isAbsolute(runtimeRoot) || path.normalize(runtimeRoot) !== runtimeRoot || runtimeRoot === '/'
      || lstatSync(runtimeRoot).isSymbolicLink() || !lstatSync(runtimeRoot).isDirectory() || realpathSync(runtimeRoot) !== runtimeRoot) {
      throw new Error('Runtime release root must be a real non-symlink directory')
    }
    const releaseFile = path.join(runtimeRoot, '.trada-release.json')
    if (existsSync(releaseFile)) {
      const identity = readJson(releaseFile)
      runtimeCommit = identity.source?.commit ?? null
      runtimeRelease = path.basename(runtimeRoot)
    }
  }
  if (stateFile && existsSync(stateFile)) {
    const state = readJson(stateFile)
    if (![1, 2].includes(state.schemaVersion)) throw new Error('Unsupported frontend source state')
    const anchored = !runtimeCommit || (state.runtimeCommit === runtimeCommit && state.runtimeRelease === runtimeRelease)
    if (anchored && state.frontends && Object.hasOwn(state.frontends, app)) {
      const entry = state.frontends[app]
      const expectedLive = validateDigestMap(entry.artifacts, 'frontend state artifacts')
      const previousRetained = new Set(validateRetainedAssetsList(entry.retainedAssets ?? [], expectedLive))
      const ownedAssets = Object.create(null)
      for (const [relative, digest] of Object.entries(expectedLive)) {
        if (isCarryableHashedAsset(relative) && !previousRetained.has(relative)) ownedAssets[relative] = digest
      }
      return { expectedLive, ownedAssets }
    }
  }
  if (!runtimeRoot) throw new Error(`Previous static baseline is unavailable for ${app}`)
  const distRoot = frontendDistRoot(runtimeRoot, app)
  if (!existsSync(distRoot)) throw new Error(`Previous immutable static dist baseline is unavailable for ${app}`)
  const distInventory = artifactInventory(distRoot)
  const expectedLive = Object.assign(Object.create(null), distInventory)
  const fullRetainedFile = path.join(runtimeRoot, '.trada-static-retained.json')
  if (existsSync(fullRetainedFile)) {
    const retained = readJson(fullRetainedFile)
    if (retained.schemaVersion !== 1 || !retained.apps || typeof retained.apps !== 'object' || Array.isArray(retained.apps)) {
      throw new Error('Invalid full release retained static manifest')
    }
    const entry = retained.apps[app]
    if (entry) {
      const retainedHashes = validateDigestMap(entry, 'full release retained app entry')
      for (const relative of validateRetainedAssetsList(Object.keys(retainedHashes).sort())) {
        if (Object.hasOwn(expectedLive, relative)) throw new Error(`Retained asset overlaps baseline build: ${relative}`)
        expectedLive[relative] = retainedHashes[relative]
      }
    }
  }
  const ownedAssets = Object.create(null)
  for (const [relative, digest] of Object.entries(distInventory)) {
    if (isCarryableHashedAsset(relative)) ownedAssets[relative] = digest
  }
  return { expectedLive, ownedAssets }
}

export function carryPreviousHashedAssets(previousLive, stageDir, app, { stateFile = null, runtimeRoot = null } = {}) {
  if (!isFrontendApp(app)) throw new Error('Unknown frontend app')
  for (const [label, directory] of [['Previous static root', previousLive], ['Stage static root', stageDir]]) {
    if (!path.isAbsolute(directory) || path.normalize(directory) !== directory || directory === '/'
      || lstatSync(directory).isSymbolicLink() || !lstatSync(directory).isDirectory() || realpathSync(directory) !== directory) {
      throw new Error(`${label} must be a real non-symlink directory`)
    }
  }
  const { expectedLive, ownedAssets } = resolvePreviousStaticBaseline(app, stateFile, runtimeRoot)
  const actualLive = artifactInventory(previousLive)
  if (!inventoriesEqual(actualLive, expectedLive)) {
    throw new Error(`Previous static root drifted from baseline release: ${app}`)
  }
  const retainedAssets = []
  const retainedHashes = Object.create(null)
  for (const relative of Object.keys(ownedAssets).sort()) {
    const expectedDigest = ownedAssets[relative]
    const target = path.join(stageDir, relative)
    if (existsSync(target)) continue
    const source = path.join(previousLive, relative)
    const stat = lstatSync(source)
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Unsupported artifact: ${relative}`)
    if (sha256(readFileSync(source)) !== expectedDigest) throw new Error(`Previous static asset digest drift: ${relative}`)
    mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 })
    copyFileSync(source, target, constants.COPYFILE_EXCL)
    if (sha256(readFileSync(target)) !== expectedDigest) throw new Error(`Copied static asset digest mismatch: ${relative}`)
    retainedAssets.push(relative)
    retainedHashes[relative] = expectedDigest
  }
  return {
    schemaVersion: 1,
    app,
    retainedAssets,
    retainedHashes: Object.fromEntries(retainedAssets.map((file) => [file, retainedHashes[file]])),
  }
}

export function recordFullRetained(outputFile, rollbackRoot) {
  const apps = Object.create(null)
  if (existsSync(rollbackRoot)) {
    for (const name of readdirSync(rollbackRoot).sort()) {
      const match = /^full-retained-([a-z]+)\.json$/.exec(name)
      if (!match || !isFrontendApp(match[1])) continue
      const raw = readFileSync(path.join(rollbackRoot, name), 'utf8').trim()
      if (!raw) continue
      const parsed = JSON.parse(raw)
      if (parsed.schemaVersion !== 1 || parsed.app !== match[1]) throw new Error(`Invalid full retained manifest: ${name}`)
      const files = validateRetainedAssetsList(parsed.retainedAssets ?? [])
      if (!files.length) continue
      const hashes = Object.create(null)
      for (const file of files) {
        const digest = parsed.retainedHashes?.[file]
        if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) throw new Error(`Invalid full retained hash: ${file}`)
        hashes[file] = digest
      }
      apps[match[1]] = hashes
    }
  }
  atomicJson(outputFile, { schemaVersion: 1, apps })
}

export function verifyFullStaticWithRetained(sourceDist, liveDir, app, retainedManifestFile) {
  if (!isFrontendApp(app)) throw new Error('Unknown frontend app')
  const sourceFiles = artifactInventory(sourceDist)
  const liveFiles = artifactInventory(liveDir)
  const retainedManifest = readJson(retainedManifestFile)
  if (retainedManifest.schemaVersion !== 1 || !retainedManifest.apps || typeof retainedManifest.apps !== 'object' || Array.isArray(retainedManifest.apps)) {
    throw new Error('Invalid full release retained static manifest')
  }
  const retainedHashes = retainedManifest.apps[app] ?? {}
  if (typeof retainedHashes !== 'object' || Array.isArray(retainedHashes)) throw new Error('Invalid full release retained app entry')
  const retainedKeys = validateRetainedAssetsList(Object.keys(retainedHashes).sort())
  const expected = Object.create(null)
  for (const [file, digest] of Object.entries(sourceFiles)) expected[file] = digest
  for (const file of retainedKeys) {
    const digest = retainedHashes[file]
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) throw new Error(`Invalid retained asset hash: ${file}`)
    if (Object.hasOwn(expected, file)) throw new Error(`Retained asset overlaps candidate build: ${file}`)
    expected[file] = digest
  }
  if (!inventoriesEqual(liveFiles, expected)) {
    throw new Error(`Full static bytes differ from candidate + retained assets: ${app}`)
  }
}

function extractRetainedDir(values) {
  if (values[0] === '--retained-dir') {
    if (!values[1]) throw new Error('Missing --retained-dir value')
    return { retainedDir: values[1], rest: values.slice(2) }
  }
  return { retainedDir: null, rest: values }
}

function extractSelectorSurface(values) {
  if (values[0] === '--selector') {
    const live = values[1]
    const backup = values[2]
    if (!live || !backup || !path.isAbsolute(live) || !path.isAbsolute(backup)) throw new Error('Invalid selector surface')
    return { selector: { live, backup }, rest: values.slice(3) }
  }
  return { selector: null, rest: values }
}

function readSurfaceRetainedAssets(retainedDir, app, artifacts) {
  if (!retainedDir) return []
  const file = path.join(retainedDir, `frontend-retained-${app}.json`)
  if (!existsSync(file)) return []
  const raw = readFileSync(file, 'utf8').trim()
  if (!raw) return []
  const parsed = JSON.parse(raw)
  if (parsed.schemaVersion !== 1 || parsed.app !== app) throw new Error(`Invalid retained frontend record for ${app}`)
  return validateRetainedAssetsList(parsed.retainedAssets ?? [], artifacts)
}

export function atomicJson(file, value) {
  const temporary = `${file}.tmp-${process.pid}`
  const fd = openSync(temporary, 'wx', 0o600)
  try { writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`); fsyncSync(fd) } finally { closeSync(fd) }
  renameSync(temporary, file)
  const directory = openSync(path.dirname(file), 'r')
  try { fsyncSync(directory) } finally { closeSync(directory) }
}

export function readEffectiveSourceState(runtimeRoot, stateFile, ...rootPairs) {
  let runtime
  try {
    runtime = validateInventory(readJson(path.join(runtimeRoot, '.trada-source.json')))
    const runtimeIdentity = readJson(path.join(runtimeRoot, '.trada-release.json'))
    if (runtimeIdentity.source?.commit !== runtime.commit || runtimeIdentity.source?.dirty !== false) throw new Error('Runtime source identity mismatch')
  }
  catch { return { mode: 'blocked', apps: [], reasons: ['production-source-baseline-unavailable'] } }
  let baseline = runtime
  let frontends = {}
  let overlay = null
  const roots = Object.fromEntries(Array.from({ length: rootPairs.length / 2 }, (_, index) => rootPairs.slice(index * 2, index * 2 + 2)))
  if (existsSync(stateFile)) {
    try {
      const state = readJson(stateFile)
      if (![1, 2].includes(state.schemaVersion)) throw new Error('Unsupported frontend source state')
      if (state.runtimeCommit === runtime.commit && state.runtimeRelease === path.basename(runtimeRoot)) {
        baseline = validateInventory(state.inventory)
        if (state.dependencySources !== undefined) validateReleaseDependencySources(baseline,state.dependencySources)
        if (!state.frontends || typeof state.frontends !== 'object' || Array.isArray(state.frontends)) throw new Error('Invalid frontend state identities')
        for (const [app, entry] of Object.entries(state.frontends)) {
          if (!isFrontendApp(app)) throw new Error('Unknown frontend state app')
          if (!/^[0-9a-f]{40}$/.test(entry?.commit)) throw new Error('Invalid frontend state commit')
          if (!roots[app] || entry.live !== roots[app]) throw new Error('Frontend static root drift')
          const identity = readJson(path.join(roots[app], 'release-metadata.json'))
          if (identity.source?.commit !== entry.commit || identity.source?.dirty !== false || identity.app?.key !== app) throw new Error('Frontend identity drift')
          if (!inventoriesEqual(artifactInventory(roots[app]), entry.artifacts)) throw new Error('Frontend artifact drift')
          if (entry.retainedAssets !== undefined) validateRetainedAssetsList(entry.retainedAssets, entry.artifacts)
        }
        if (state.selector !== undefined) {
          if (!state.selector || typeof state.selector !== 'object' || Array.isArray(state.selector)) throw new Error('Invalid selector state')
          if (!/^[0-9a-f]{40}$/.test(state.selector.commit)) throw new Error('Invalid selector state commit')
          if (!roots.selector || state.selector.live !== roots.selector) throw new Error('Selector static root drift')
          if (!inventoriesEqual(artifactInventory(roots.selector, { requireReleaseMetadata: false }), state.selector.artifacts)) throw new Error('Selector artifact drift')
        }
        frontends = state.frontends
        overlay = state
      }
    } catch { return { mode: 'blocked', apps: [], reasons: ['frontend-state-invalid'] } }
  }
  try { baseline = applyToolingState(baseline, path.join(path.dirname(stateFile), 'tooling-source.json'), runtimeRoot) }
  catch { return { mode: 'blocked', apps: [], reasons: ['deployment-tooling-state-invalid'] } }
  let checkedBackends = null
  if (Object.keys(overlay?.backends ?? {}).length) {
    try { checkedBackends = readBackends(runtimeRoot,overlay); verifyBackendEntries(checkedBackends,path.dirname(stateFile)) }
    catch { return {mode:'blocked',apps:[],reasons:['backend-state-unavailable-or-drifted']} }
  }
  return {baseline,runtime,frontends,overlay,roots,checkedBackends}
}

function sourcePlan(nginxSite, runtimeRoot, candidateRoot, stateFile, expectedCommit, ...rootPairs) {
  const candidate = validateInventory(readJson(path.join(candidateRoot, '.trada-source.json')))
  const candidateIdentity = readJson(path.join(candidateRoot, '.trada-release.json'))
  if (candidate.commit !== expectedCommit || candidateIdentity.source?.commit !== expectedCommit || candidateIdentity.source?.dirty !== false) throw new Error('Candidate source identity does not match confirmed commit')
  const source = readEffectiveSourceState(runtimeRoot,stateFile,...rootPairs)
  if (source.mode === 'blocked') return source
  const {baseline,runtime,frontends,overlay,roots,checkedBackends} = source
  const manifest = readJson(path.join(candidateRoot,'trada/foundation/shared/src/app-manifest.json'))
  const baselineRoots = [runtimeRoot]
  // Retained immutable releases can hold the source identity of a prior partial
  // deployment. Only exact Git blob matches are accepted by the reader.
  for (const entry of readdirSync(path.dirname(runtimeRoot),{withFileTypes:true})) if (entry.isDirectory()) {
    const directory = path.join(path.dirname(runtimeRoot),entry.name)
    try { if (readJson(path.join(directory,'.trada-source.json')).commit === baseline.commit) baselineRoots.push(directory) } catch { /* Not a retained source tree. */ }
  }
  const dependencyContext = loadReleaseDependencyContext(baseline,candidate,manifest,{baselineRoots,candidateRoot,baselineSources:overlay?.dependencySources})
  const verifiedNginxAdditions = Boolean(nginxSite && baseline.nginxHash !== candidate.nginxHash)
  if (verifiedNginxAdditions) {
    const liveNginx = execFileSync('sudo', ['cat', '--', nginxSite])
    const candidateNginx = readFileSync(path.join(candidateRoot, 'docs/ops/nginx-trada-dual-app.conf'))
    if (!liveNginx.equals(candidateNginx) || `sha256:${sha256(candidateNginx)}` !== candidate.nginxHash) {
      verifyManagedNginxRelease(liveNginx, candidateNginx, baseline.nginxHash, candidate.nginxHash)
    }
  }
  const plan = planAppRelease(baseline, candidate, manifest, {dependencyContext, verifiedNginxAdditions,
    relocatedMigrationPaths:relocatedMigrationPaths(candidateRoot, baselineRoots, baseline, candidate, manifest)})
  let backends = {}
  if (plan.mode === 'app' || Object.keys(overlay?.backends ?? {}).length) {
    try {
      backends = checkedBackends ?? readBackends(runtimeRoot, overlay)
      if (plan.mode === 'app' && plan.backendApps.some((app) => !backends[app])) throw new Error('Missing backend baseline')
      if (!checkedBackends) verifyBackendEntries(backends, path.dirname(stateFile))
    } catch { return { mode: 'blocked', apps: [], reasons: ['backend-state-unavailable-or-drifted'] } }
  }
  if (plan.apps.includes('stoka') && (!roots.stoka || !existsSync(roots.stoka))) return { mode: 'blocked', apps: [], reasons: ['stoka-static-baseline-unavailable'] }
  return { ...plan, runtimeCommit: runtime.commit, ...(plan.mode === 'app' ? { expectedBackends: backends } : {}), expectedFrontendCommits: Object.fromEntries((plan.frontendApps ?? plan.apps).map((app) => [app, frontends[app]?.commit ?? runtime.commit])) }
}

export function selectPlan(runtimeRoot, candidateRoot, stateFile, expectedCommit, ...rootPairs) {
  return sourcePlan(null, runtimeRoot, candidateRoot, stateFile, expectedCommit, ...rootPairs)
}

export function artifactInventory(root, { ignoreBackupMarker = false, requireReleaseMetadata = true } = {}) {
  const files = Object.create(null)
  function visit(directory, prefix = '') {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = `${prefix}${entry.name}`
      if (ignoreBackupMarker && relative === '.trada-frontend-backup' && entry.isFile()) continue
      if (!/^[A-Za-z0-9_./@+-]+$/.test(relative) || entry.isSymbolicLink()) throw new Error(`Unsupported artifact path: ${relative}`)
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) visit(file, `${relative}/`)
      else if (entry.isFile()) files[relative] = sha256(readFileSync(file))
      else throw new Error(`Unsupported artifact: ${relative}`)
    }
  }
  if (!lstatSync(root).isDirectory()) throw new Error('Static root must be a real directory')
  visit(root)
  if (!files['index.html'] || (requireReleaseMetadata && !files['release-metadata.json'])) throw new Error('Missing static release identity or HTML')
  return files
}

export function validateWebRoot(live, reserved, { requireReleaseMetadata = true } = {}) {
  if (!path.isAbsolute(live) || path.normalize(live) !== live || live === '/' || lstatSync(live).isSymbolicLink()) throw new Error('Unsafe static root')
  const actual = realpathSync(live)
  if (actual !== live) throw new Error('Static root or parent is a symlink')
  for (const item of reserved.filter(Boolean)) {
    const other = existsSync(item) ? realpathSync(item) : path.resolve(item)
    if (actual === other || actual.startsWith(`${other}/`) || other.startsWith(`${actual}/`)) throw new Error('Static root overlaps another reserved resource')
  }
  artifactInventory(live, { requireReleaseMetadata })
}

// A first full release has no Label static root yet. Resolve its existing
// ancestor before any staging or swap so an absent path cannot hide a symlink
// or overlap a different application's static/data resource.
export function validateCandidateWebRoot(live, reserved) {
  if (!path.isAbsolute(live) || path.normalize(live) !== live || live === '/') throw new Error('Unsafe candidate static root')
  let ancestor = live
  while (true) {
    try {
      const identity = lstatSync(ancestor)
      if (identity.isSymbolicLink() || (ancestor !== live && !identity.isDirectory())) throw new Error('Candidate static root has an unsafe ancestor')
      break
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      const parent = path.dirname(ancestor)
      if (parent === ancestor) throw new Error('Candidate static root has no existing ancestor')
      ancestor = parent
    }
  }
  const actual = path.join(realpathSync(ancestor), path.relative(ancestor, live))
  if (actual !== live) throw new Error('Candidate static root or parent is a symlink')
  for (const item of reserved.filter(Boolean)) {
    const other = existsSync(item) ? realpathSync(item) : path.resolve(item)
    if (actual === other || actual.startsWith(`${other}/`) || other.startsWith(`${actual}/`)) throw new Error('Candidate static root overlaps another reserved resource')
  }
  if (existsSync(live)) validateWebRoot(live, reserved)
}

export function validateStaticParent(parent, runtimeRoot, reserved) {
  if (!path.isAbsolute(parent) || path.normalize(parent) !== parent || parent === '/' || realpathSync(path.dirname(parent)) !== path.dirname(parent)) throw new Error('Stoka static parent must have a real, existing, non-symlink parent directory')
  for (const resource of reserved.filter(Boolean)) {
    const other = existsSync(resource) ? realpathSync(resource) : path.resolve(resource)
    if (parent === other || parent.startsWith(`${other}/`) || other.startsWith(`${parent}/`)) throw new Error('Stoka static parent overlaps another reserved resource')
  }
  if (existsSync(parent)) {
    if (!lstatSync(parent).isDirectory() || realpathSync(parent) !== parent) throw new Error('Stoka static parent must be a real directory')
    if (readdirSync(parent).length) {
      const marker = path.join(parent, '.trada-stoka-static')
      if (!existsSync(marker) || !lstatSync(marker).isFile() || lstatSync(marker).isSymbolicLink() || readFileSync(marker, 'utf8') !== 'trada-stoka-static-v1\n') throw new Error('Stoka static parent is not an owned static deployment directory')
    }
  } else if (lstatSync(path.dirname(parent)).isSymbolicLink()) throw new Error('Unsafe Stoka static parent')
  const topologyFile = path.join(runtimeRoot, '.trada-static-topology.json')
  if (existsSync(topologyFile)) {
    const topology = readJson(topologyFile)
    if (topology.schemaVersion !== 1 || topology.stokaStaticParent !== parent) throw new Error('Stoka static parent changed; relocate it with a separate verified migration before deployment')
  }
}

export function verifyPublic(root, origin, app, commit) {
  if (!isFrontendApp(app)) throw new Error('Unknown frontend app')
  const identity = readJson(path.join(root, 'release-metadata.json'))
  if (identity.source?.commit !== commit || identity.source?.dirty !== false || identity.app?.key !== app) throw new Error('Static release identity mismatch')
  const inventory = artifactInventory(root)
  // Check the exact HTML and every produced file, including lazy chunks. A 200 SPA
  // fallback or another release with the same app version must not pass.
  for (const [file, hash] of Object.entries(inventory)) {
    // A proxy or filesystem bridge may briefly serve the old inode just after
    // rename. Retry exact bytes; never accept a stale version or an SPA fallback.
    let failure
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const bytes = execFileSync('curl', ['--fail', '--silent', '--show-error', '--connect-timeout', '3', '--max-time', '20', `${origin}/trada/${app}/${file}`], { maxBuffer: 64 * 1024 * 1024 })
        if (sha256(bytes) !== hash) throw new Error(`Public artifact mismatch: ${file}`)
        failure = null
        break
      } catch (error) { failure = error }
      if (attempt < 2) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000)
    }
    if (failure) throw failure
  }
}

const SELECTOR_PUBLIC_ROOT_FILES = new Set([
  'manifest.webmanifest',
  'install.js',
  'service-worker.js',
  'install-192.png',
  'install-512.png',
  'styles.css',
  'foundation.css',
  'typography.css',
])
const SELECTOR_PUBLIC_FONT_CSS = /^fonts\/[a-z0-9-]+\/face\.css$/

export function verifyPublicSelector(root, origin) {
  const inventory = artifactInventory(root, { requireReleaseMetadata: false })
  const targets = Object.entries(inventory).filter(([file]) =>
    file === 'index.html' || SELECTOR_PUBLIC_ROOT_FILES.has(file) || SELECTOR_PUBLIC_FONT_CSS.test(file))
  for (const [file, hash] of targets) {
    const url = file === 'index.html' ? `${origin}/trada/` : `${origin}/trada/${file}`
    let failure
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const bytes = execFileSync('curl', ['--fail', '--silent', '--show-error', '--connect-timeout', '3', '--max-time', '20', url], { maxBuffer: 64 * 1024 * 1024 })
        if (sha256(bytes) !== hash) throw new Error(`Public selector artifact mismatch: ${file}`)
        failure = null
        break
      } catch (error) { failure = error }
      if (attempt < 2) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000)
    }
    if (failure) throw failure
  }
}

export function verifyPublicIdentity(origin, app, commit) {
  if (!isFrontendApp(app)) throw new Error('Unknown frontend app')
  const bytes = execFileSync('curl', ['--fail', '--silent', '--show-error', '--connect-timeout', '3', '--max-time', '20', `${origin}/trada/${app}/release-metadata.json`], { maxBuffer: 1024 * 1024 })
  const identity = JSON.parse(bytes)
  if (identity.source?.commit !== commit || identity.source?.dirty !== false || identity.app?.key !== app) throw new Error('Public frontend identity differs from the confirmed commit')
}

export function inspectPending(deployRoot) {
  const pending = readJson(path.join(deployRoot, 'frontend-pending'))
  const surfaces = pending.schemaVersion === 1 ? [{ app: pending.app, live: pending.live, backup: pending.backup }] : pending.surfaces
  if (![1, 2].includes(pending.schemaVersion) || !Array.isArray(surfaces) || surfaces.length === 0 || new Set(surfaces.map((entry) => entry.app)).size !== surfaces.length) throw new Error('Unrecognized pending frontend release')
  const releaseId = path.basename(pending.rollbackRoot)
  if (!/^[A-Za-z0-9._-]+$/.test(releaseId) || pending.rollbackRoot !== path.join(deployRoot, 'rollbacks', releaseId)
    || pending.state !== path.join(deployRoot, 'frontend-source.json')) throw new Error('Pending release paths do not match the deployment layout')
  function matches(directory, expected, backup = false, requireReleaseMetadata = true) {
    try { return inventoriesEqual(artifactInventory(directory, { ignoreBackupMarker: backup, requireReleaseMetadata }), expected) } catch { return false }
  }
  let selector
  if (pending.selector !== undefined) {
    const { live, backup } = pending.selector ?? {}
    if (!path.isAbsolute(live) || path.normalize(live) !== live || live === '/'
      || backup !== path.join(path.dirname(live), `.selector.frontend-previous-${releaseId}`)) throw new Error('Pending selector paths are invalid')
    const previous = readJson(path.join(pending.rollbackRoot, 'frontend-previous-selector.json'))
    const candidate = readJson(path.join(pending.rollbackRoot, 'frontend-candidate-selector.json'))
    selector = {
      ...pending.selector,
      liveMatchesPrevious: matches(live, previous, false, false),
      liveMatchesCandidate: matches(live, candidate, false, false),
      backupMatchesPrevious: matches(backup, previous, true, false),
    }
  }
  return {
    ...pending, releaseId,
    ...(selector ? { selector } : {}),
    surfaces: surfaces.map((surface) => {
      const { app, live, backup } = surface
      if (!isFrontendApp(app) || !path.isAbsolute(live) || path.normalize(live) !== live || live === '/'
        || backup !== path.join(path.dirname(live), `.${app}.frontend-previous-${releaseId}`)) throw new Error('Pending frontend paths are invalid')
      const suffix = pending.schemaVersion === 1 ? '' : `-${app}`
      const previous = readJson(path.join(pending.rollbackRoot, `frontend-previous${suffix}.json`))
      const candidate = readJson(path.join(pending.rollbackRoot, `frontend-candidate${suffix}.json`))
      return { ...surface, liveMatchesPrevious: matches(live, previous), liveMatchesCandidate: matches(live, candidate), backupMatchesPrevious: matches(backup, previous, true) }
    }),
    previousSourceStatePresent: existsSync(path.join(pending.rollbackRoot, 'frontend-source.previous.json')),
  }
}

function main(args) {
  const [command, ...values] = args
  if (command === 'source-inventory') {
    const state = readEffectiveSourceState(...values)
    if (state.mode === 'blocked') throw new Error(state.reasons.join(', '))
    console.log(JSON.stringify(state.baseline))
  } else if (command === 'verify-candidate') verifyCandidateFiles(values[0], readJson(path.join(values[0], '.trada-source.json')))
  else if (command === 'plan') console.log(JSON.stringify(selectPlan(...values)))
  else if (command === 'plan-full') console.log(JSON.stringify(sourcePlan(...values)))
  else if (command === 'result-scope') assertAppScope(parseReleaseResult(readFileSync(values[0], 'utf8'), values[1]), values[2])
  else if (command === 'scope') assertAppScope(readJson(values[0]), readFileSync(values[1], 'utf8').trim())
  else if (command === 'inspect-pending') console.log(JSON.stringify(inspectPending(values[0]), null, 2))
  else if (command === 'paths') validateWebRoot(values[0], values.slice(1))
  else if (command === 'paths-selector') validateWebRoot(values[0], values.slice(1), { requireReleaseMetadata: false })
  else if (command === 'candidate-paths') validateCandidateWebRoot(values[0], values.slice(1))
  else if (command === 'static-parent' || command === 'init-static-parent') {
    validateStaticParent(values[0], values[1], values.slice(2))
    if (command === 'init-static-parent') {
      if (!existsSync(values[0])) mkdirSync(values[0], { mode: 0o755 })
      const marker = path.join(values[0], '.trada-stoka-static')
      if (!existsSync(marker)) writeFileSync(marker, 'trada-stoka-static-v1\n', { flag: 'wx', mode: 0o644 })
    }
  }
  else if (command === 'static-topology') atomicJson(values[0], { schemaVersion: 1, stokaStaticParent: values[1] })
  else if (command === 'nginx') {
    const inventory = validateInventory(readJson(values[0]))
    if (`sha256:${sha256(readFileSync(values[1]))}` !== inventory.nginxHash) throw new Error('Live Nginx differs from the confirmed source baseline; reconcile configuration or use a full release')
  }
  else if (command === 'inventory') atomicJson(values[1], artifactInventory(values[0]))
  else if (command === 'inventory-selector') atomicJson(values[1], artifactInventory(values[0], { requireReleaseMetadata: false }))
  else if (command === 'carry-assets') {
    const [previousLive, stageDir, app, stateFile = '', runtimeRoot = ''] = values
    console.log(JSON.stringify(carryPreviousHashedAssets(previousLive, stageDir, app, {
      stateFile: stateFile || null,
      runtimeRoot: runtimeRoot || null,
    })))
  } else if (command === 'record-full-retained') recordFullRetained(values[0], values[1])
  else if (command === 'verify-full-static') verifyFullStaticWithRetained(values[0], values[1], values[2], values[3])
  else if (command === 'compare') {
    if (!inventoriesEqual(artifactInventory(values[0]), readJson(values[1]))) throw new Error('Static backup/candidate checksum mismatch')
  } else if (command === 'compare-selector') {
    if (!inventoriesEqual(artifactInventory(values[0], { requireReleaseMetadata: false }), readJson(values[1]))) throw new Error('Static backup/candidate checksum mismatch')
  } else if (command === 'public') verifyPublic(...values)
  else if (command === 'public-selector') verifyPublicSelector(...values)
  else if (command === 'public-identity') verifyPublicIdentity(...values)
  else if (command === 'pending') {
    const { selector, rest } = extractSelectorSurface(values)
    const [file, rollbackRoot, state, ...entries] = rest
    const surfaces = parseSurfaces(entries)
    atomicJson(file, { schemaVersion: 2, surfaces, ...(selector ? { selector } : {}), rollbackRoot, state })
  } else if (command === 'restore-state') {
    if (values[1]) atomicJson(values[0], readJson(values[1]))
    else if (existsSync(values[0])) {
      unlinkSync(values[0])
      const directory = openSync(path.dirname(values[0]), 'r')
      try { fsyncSync(directory) } finally { closeSync(directory) }
    }
  }
  else if (command === 'state') {
    const { retainedDir, rest: afterRetained } = extractRetainedDir(values)
    const { selector: selectorSurface, rest } = extractSelectorSurface(afterRetained)
    const [file, candidateFile, runtimeCommit, runtimeRelease, ...entries] = rest
    const surfaces = parseSurfaces(entries)
    const inventory = validateInventory(readJson(candidateFile))
    let frontends = {}
    let backends = {}
    let backendRollbacks = {}
    let selector
    if (existsSync(file)) {
      const previous = readJson(file)
      if (previous.runtimeCommit === runtimeCommit && previous.runtimeRelease === runtimeRelease) { frontends = previous.frontends ?? {}; backends = previous.backends ?? {}; backendRollbacks = previous.backendRollbacks ?? {}; selector = previous.selector }
    }
    for (const { app, backup, live } of surfaces) {
      const artifacts = artifactInventory(live)
      const retainedAssets = readSurfaceRetainedAssets(retainedDir, app, artifacts)
      frontends[app] = { commit: inventory.commit, backup, live, artifacts, ...(retainedAssets.length ? { retainedAssets } : {}) }
    }
    if (selectorSurface) {
      const artifacts = artifactInventory(selectorSurface.live, { requireReleaseMetadata: false })
      selector = { commit: inventory.commit, backup: selectorSurface.backup, live: selectorSurface.live, artifacts }
    }
    const dependencySources=captureReleaseDependencySources(path.dirname(candidateFile),inventory,readJson(path.join(path.dirname(candidateFile),'trada/foundation/shared/src/app-manifest.json')))
    atomicJson(file, { dependencySources, schemaVersion: Object.keys(backends).length ? 2 : 1, runtimeCommit, runtimeRelease, inventory, frontends, ...(selector ? { selector } : {}), ...(Object.keys(backends).length ? { backends, backendRollbacks } : {}), lastFrontendRelease: { apps: surfaces.map(({ app }) => app), commit: inventory.commit, surfaces, ...(selectorSurface ? { selector: selectorSurface } : {}) } })
  } else if (command === 'backend-config') {
    const [planFile, app, configFile] = values
    const plan = readJson(planFile)
    if (!plan.backendApps?.includes(app) || !plan.expectedBackends?.[app]) throw new Error('Backend is outside the planned release scope')
    assertRuntimeConfig(app, plan.expectedBackends[app].config, readJson(configFile))
  } else if (command === 'backend-record') {
    const [file, root, app, commit, configFile] = values
    const backends = existsSync(file) ? readJson(file).backends : {}
    backends[app] = captureBackend(root, app, commit, readJson(configFile))
    atomicJson(file, { schemaVersion: 1, backends })
  } else if (command === 'backend-verify') {
    const [file, deployRoot] = values
    verifyBackendEntries(readJson(file).backends, deployRoot)
  } else if (command === 'backend-unit') {
    const [planFile, app, candidateRoot, output] = values
    const entry = readJson(planFile).expectedBackends[app]
    const service = ['folio', 'buttercheck', 'label', 'pacta'].includes(app) ? `trada-${app}` : app
    const contents = readFileSync(path.join(entry.config.unitDir, `${service}.service`), 'utf8')
    writeFileSync(output, rewriteBackendUnit(contents, app, entry.root, candidateRoot), { flag: 'wx', mode: 0o600 })
  } else if (command === 'backend-proof') {
    const [deployRoot, commit, ...apps] = values
    const state = readJson(path.join(deployRoot, 'frontend-source.json'))
    if (state.schemaVersion !== 2 || !apps.length || apps.some((app) => state.backends?.[app]?.commit !== commit)) throw new Error('Backend state does not match confirmed release')
    const runtime = realpathSync(path.join(deployRoot, 'current'))
    const identity = readJson(path.join(runtime, '.trada-release.json'))
    if (state.runtimeCommit !== identity.source?.commit || state.runtimeRelease !== path.basename(runtime)) throw new Error('Backend proof anchor mismatch')
    verifyBackendEntries(Object.fromEntries(apps.map((app) => [app, state.backends[app]])), deployRoot)
    console.log('Backend source and running artifacts verified')
  } else if (command === 'app-state') {
    const { retainedDir, rest: afterRetained } = extractRetainedDir(values)
    const { selector: selectorSurface, rest } = extractSelectorSurface(afterRetained)
    const [file, candidateFile, runtimeCommit, runtimeRelease, backendFile, planFile, ...entries] = rest
    const inventory = validateInventory(readJson(candidateFile))
    const previous = existsSync(file) ? readJson(file) : {}
    const sameAnchor = previous.runtimeCommit === runtimeCommit && previous.runtimeRelease === runtimeRelease
    const frontends = sameAnchor ? previous.frontends ?? {} : {}
    let selector = sameAnchor ? previous.selector : undefined
    const backends = { ...(sameAnchor ? previous.backends ?? {} : {}), ...readJson(backendFile).backends }
    const surfaces = entries.length ? parseSurfaces(entries) : []
    for (const { app, backup, live } of surfaces) {
      const artifacts = artifactInventory(live)
      const retainedAssets = readSurfaceRetainedAssets(retainedDir, app, artifacts)
      frontends[app] = { commit: inventory.commit, backup, live, artifacts, ...(retainedAssets.length ? { retainedAssets } : {}) }
    }
    if (selectorSurface) {
      const artifacts = artifactInventory(selectorSurface.live, { requireReleaseMetadata: false })
      selector = { commit: inventory.commit, backup: selectorSurface.backup, live: selectorSurface.live, artifacts }
    }
    const plan = readJson(planFile)
    const backendRollbacks = sameAnchor ? previous.backendRollbacks ?? {} : {}
    for (const app of plan.backendApps) backendRollbacks[app] = { root: plan.expectedBackends[app].root, rollbackRoot: path.dirname(planFile) }
    const dependencySources=captureReleaseDependencySources(path.dirname(candidateFile),inventory,readJson(path.join(path.dirname(candidateFile),'trada/foundation/shared/src/app-manifest.json')))
    atomicJson(file, { dependencySources, schemaVersion: 2, runtimeCommit, runtimeRelease, inventory, frontends, ...(selector ? { selector } : {}), backends, backendRollbacks })
  } else if (command === 'app-pending') {
    const { selector, rest } = extractSelectorSurface(values)
    const [file, rollbackRoot, candidateRoot, state, planFile, ...entries] = rest
    if (existsSync(file)) throw new Error('App release already pending')
    atomicJson(file, { schemaVersion: 1, rollbackRoot, candidateRoot, state, plan: readJson(planFile), surfaces: entries.length ? parseSurfaces(entries) : [], ...(selector ? { selector } : {}) })
  } else if (command === 'inspect-app-pending') {
    console.log(JSON.stringify(inspectAppPending(values[0]), null, 2))
  } else if (command === 'retained-backends') {
    const [runtimeRoot, stateFile] = values
    const state = existsSync(stateFile) ? readJson(stateFile) : null
    const entries = readBackends(runtimeRoot, state)
    const toolingRoots = retainedToolingRoots(path.join(path.dirname(stateFile), 'tooling-source.json'), runtimeRoot)
    for (const root of new Set([...Object.values(entries).map((entry) => entry.root), ...toolingRoots])) {
      if (typeof root !== 'string' || path.dirname(root) !== path.dirname(runtimeRoot)) throw new Error('Invalid retained backend root')
      console.log(root)
    }
  } else if (command === 'app-ownership') {
    const [root, rollbackRoot, apps] = values
    atomicJson(path.join(root, '.trada-app-release.json'), { schemaVersion: 1, root, rollbackRoot, apps: apps.split(',') })
  } else if (command === 'app-cleanup-plan') {
    console.log(JSON.stringify(appCleanupPlan(values[0], readJson(values[1]))))
  } else if (command === 'result' || command === 'result-json') {
    const result = parseReleaseResult(readFileSync(values[0], 'utf8'), values[1])
    console.log(command === 'result-json' ? JSON.stringify(result) : result.mode === 'full' ? '-' : result.apps.join(','))
  } else throw new Error(`Unknown artifact operation: ${command}`)
}

export function assertAppScope(plan, app) {
  if (!frontendApps.includes(app) || plan.backendApps?.includes('passauth')
    || !['app', 'frontend'].includes(plan.mode) || plan.apps?.length !== 1 || plan.apps[0] !== app) throw new Error(`Requested App scope ${app} cannot be met; refusing to widen the release`)
}

export function appCleanupPlan(deployRoot, state) {
  const releases = path.join(deployRoot, 'releases')
  const current = realpathSync(path.join(deployRoot, 'current'))
  const retained = new Set([current, ...Object.values(state.backends ?? {}).map((entry) => entry.root), ...Object.values(state.backendRollbacks ?? {}).map((entry) => entry.root)])
  for (const root of retainedToolingRoots(path.join(deployRoot, 'tooling-source.json'), current)) retained.add(root)
  for (const root of retained) if (path.dirname(root) !== releases) throw new Error('Unsafe retained backend path')
  const roots = []
  const images = []
  const evidence = []
  const retainedEvidence = new Set(Object.values(state.backendRollbacks ?? {}).map((entry) => entry.rollbackRoot))
  for (const name of readdirSync(releases)) {
    if (!/^[A-Za-z0-9._-]+$/.test(name)) continue
    const root = path.join(releases, name)
    if (retained.has(root) || lstatSync(root).isSymbolicLink()) continue
    const markerFile = path.join(root, '.trada-app-release.json')
    if (!existsSync(markerFile) || lstatSync(markerFile).isSymbolicLink()) continue
    const marker = readJson(markerFile)
    if (marker.schemaVersion !== 1 || marker.root !== root || marker.rollbackRoot !== path.join(deployRoot, 'rollbacks', name)) throw new Error('Invalid App release ownership marker')
    if (!Array.isArray(marker.apps) || marker.apps.some((app) => !backendApps.includes(app))) throw new Error('Invalid owned backend scope')
    for (const app of marker.apps.filter((app) => ['stoka', 'richer'].includes(app))) images.push(`trada-${app}-candidate:${name}`, `trada-${app}-rollback:${name}`)
    roots.push(root)
    if (!retainedEvidence.has(marker.rollbackRoot)) evidence.push(marker.rollbackRoot)
  }
  return { roots, images, evidence }
}

export function parseReleaseResult(contents, commit) {
  const lines = contents.split('\n').filter((line) => line.startsWith('TRADA_DEPLOY_RESULT '))
  if (lines.length !== 1) throw new Error('Remote release result is missing or ambiguous; inspect server state before retrying')
  const noRuntime = /^TRADA_DEPLOY_RESULT (tooling|noop) - ([0-9a-f]{40})$/.exec(lines[0])
  if (noRuntime) {
    if (noRuntime[2] !== commit) throw new Error('Remote release commit mismatch')
    return { mode: noRuntime[1], apps: [], frontendApps: [], backendApps: [] }
  }
  const scoped = /^TRADA_DEPLOY_RESULT app (-|[a-z,]+) ([a-z,]+) ([0-9a-f]{40})$/.exec(lines[0])
  const standard = /^TRADA_DEPLOY_RESULT (full|frontend) (-|[a-z,]+) ([0-9a-f]{40})$/.exec(lines[0])
  const decode = (text, allowed = frontendApps) => {
    const apps = text === '-' ? [] : text.split(',')
    if (apps.some((app) => !allowed.includes(app)) || new Set(apps).size !== apps.length) throw new Error('Invalid remote release scope')
    return apps
  }
  if (scoped) {
    if (scoped[3] !== commit) throw new Error('Remote release commit mismatch')
    const frontendApps = decode(scoped[1])
    const selectedBackends = decode(scoped[2], backendApps)
    return { mode: 'app', apps: [...new Set([...frontendApps, ...selectedBackends])], frontendApps, backendApps: selectedBackends }
  }
  if (!standard || standard[3] !== commit || (standard[1] === 'full') !== (standard[2] === '-')) throw new Error('Remote release result does not match confirmed release')
  const apps = decode(standard[2])
  return { mode: standard[1], apps, frontendApps: apps, backendApps: [] }
}

export function inspectAppPending(deployRoot) {
  const pending = readJson(path.join(deployRoot, 'app-pending'))
  const releaseId = path.basename(pending.candidateRoot ?? '')
  if (pending.schemaVersion !== 1 || !/^[A-Za-z0-9._-]+$/.test(releaseId)
    || pending.candidateRoot !== path.join(deployRoot, 'releases', releaseId)
    || pending.rollbackRoot !== path.join(deployRoot, 'rollbacks', releaseId)
    || pending.state !== path.join(deployRoot, 'frontend-source.json')
    || pending.plan?.mode !== 'app') throw new Error('Invalid pending App release paths')
  const candidatesFile = path.join(pending.rollbackRoot, 'app-backends.json')
  const candidates = existsSync(candidatesFile) ? readJson(candidatesFile).backends : {}
  const backends = Object.fromEntries(pending.plan.backendApps.map((app) => {
    const previous = pending.plan.expectedBackends[app]
    if (!previous || path.dirname(previous.root) !== path.join(deployRoot, 'releases')) throw new Error('Unsafe previous backend path')
    const matches = (entry) => { try { if (!entry) return false; verifyBackendEntries({ [app]: entry }, deployRoot); return true } catch { return false } }
    return [app, { previous, candidate: candidates[app] ?? null, previousMatches: matches(previous), candidateMatches: matches(candidates[app]) }]
  }))
  const surfaces = pending.surfaces.map((surface) => {
    const { app, live, backup } = surface
    if (!isFrontendApp(app) || !path.isAbsolute(live) || live === '/' || path.normalize(live) !== live
      || backup !== path.join(path.dirname(live), `.${app}.frontend-previous-${releaseId}`)) throw new Error('Unsafe App static recovery path')
    const matches = (root, file) => { try { return inventoriesEqual(artifactInventory(root, { ignoreBackupMarker: true }), readJson(file)) } catch { return false } }
    return { ...surface, liveMatchesPrevious: matches(live, path.join(pending.rollbackRoot, `frontend-previous-${app}.json`)), backupMatchesPrevious: matches(backup, path.join(pending.rollbackRoot, `frontend-previous-${app}.json`)), liveMatchesCandidate: matches(live, path.join(pending.rollbackRoot, `frontend-candidate-${app}.json`)) }
  })
  let selector
  if (pending.selector !== undefined) {
    const { live, backup } = pending.selector ?? {}
    if (!path.isAbsolute(live) || live === '/' || path.normalize(live) !== live
      || backup !== path.join(path.dirname(live), `.selector.frontend-previous-${releaseId}`)) throw new Error('Unsafe App selector recovery path')
    const matches = (root, file) => { try { return inventoriesEqual(artifactInventory(root, { ignoreBackupMarker: true, requireReleaseMetadata: false }), readJson(file)) } catch { return false } }
    selector = {
      ...pending.selector,
      liveMatchesPrevious: matches(live, path.join(pending.rollbackRoot, 'frontend-previous-selector.json')),
      backupMatchesPrevious: matches(backup, path.join(pending.rollbackRoot, 'frontend-previous-selector.json')),
      liveMatchesCandidate: matches(live, path.join(pending.rollbackRoot, 'frontend-candidate-selector.json')),
    }
  }
  return { ...pending, committed: existsSync(path.join(pending.rollbackRoot, 'app-committed')), nginxSnapshot: path.join(pending.rollbackRoot, 'app-nginx.conf'), maintenanceSnapshot: path.join(pending.rollbackRoot, 'app-maintenance.conf'), backends, surfaces, ...(selector ? { selector } : {}), previousSourceStatePresent: existsSync(path.join(pending.rollbackRoot, 'app-source.previous.json')) }
}

function parseSurfaces(entries) {
  if (!entries.length || entries.length % 3 !== 0) throw new Error('Expected app/live/backup triples')
  const surfaces = Array.from({ length: entries.length / 3 }, (_, index) => {
    const [app, live, backup] = entries.slice(index * 3, index * 3 + 3)
    if (!isFrontendApp(app) || !path.isAbsolute(live) || !path.isAbsolute(backup)) throw new Error('Invalid frontend surface')
    return { app, live, backup }
  })
  if (new Set(surfaces.map(({ app }) => app)).size !== surfaces.length) throw new Error('Duplicate frontend surface')
  return surfaces
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)) } catch (error) { console.error(error.message); process.exitCode = 1 }
}
