import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, renameSync, readdirSync, lstatSync, realpathSync, existsSync, openSync, fsyncSync, closeSync, unlinkSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { validateInventory, planFrontendRelease } from './frontend-release-plan.mjs'

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))
export const frontendApps = ['passauth', 'formdesk', 'stoka', 'seal', 'expenses', 'richer', 'calculator']
const isFrontendApp = (app) => frontendApps.includes(app)

export function atomicJson(file, value) {
  const temporary = `${file}.tmp-${process.pid}`
  const fd = openSync(temporary, 'wx', 0o600)
  try { writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`); fsyncSync(fd) } finally { closeSync(fd) }
  renameSync(temporary, file)
  const directory = openSync(path.dirname(file), 'r')
  try { fsyncSync(directory) } finally { closeSync(directory) }
}

export function selectPlan(runtimeRoot, candidateRoot, stateFile, expectedCommit, ...rootPairs) {
  const candidate = validateInventory(readJson(path.join(candidateRoot, '.trada-source.json')))
  const candidateIdentity = readJson(path.join(candidateRoot, '.trada-release.json'))
  if (candidate.commit !== expectedCommit || candidateIdentity.source?.commit !== expectedCommit || candidateIdentity.source?.dirty !== false) throw new Error('Candidate source identity does not match confirmed commit')
  let runtime
  try {
    runtime = validateInventory(readJson(path.join(runtimeRoot, '.trada-source.json')))
    const runtimeIdentity = readJson(path.join(runtimeRoot, '.trada-release.json'))
    if (runtimeIdentity.source?.commit !== runtime.commit || runtimeIdentity.source?.dirty !== false) throw new Error('Runtime source identity mismatch')
  }
  catch { return { mode: 'full', apps: [], reasons: ['production-source-baseline-unavailable'] } }
  let baseline = runtime
  let frontends = {}
  const roots = Object.fromEntries(Array.from({ length: rootPairs.length / 2 }, (_, index) => rootPairs.slice(index * 2, index * 2 + 2)))
  if (existsSync(stateFile)) {
    try {
      const state = readJson(stateFile)
      if (state.schemaVersion !== 1) throw new Error('Unsupported frontend source state')
      if (state.runtimeCommit === runtime.commit && state.runtimeRelease === path.basename(runtimeRoot)) {
        baseline = validateInventory(state.inventory)
        if (!state.frontends || typeof state.frontends !== 'object' || Array.isArray(state.frontends)) throw new Error('Invalid frontend state identities')
        for (const [app, entry] of Object.entries(state.frontends)) {
          if (!isFrontendApp(app)) throw new Error('Unknown frontend state app')
          if (!/^[0-9a-f]{40}$/.test(entry?.commit)) throw new Error('Invalid frontend state commit')
          if (!roots[app] || entry.live !== roots[app]) throw new Error('Frontend static root drift')
          const identity = readJson(path.join(roots[app], 'release-metadata.json'))
          if (identity.source?.commit !== entry.commit || identity.source?.dirty !== false || identity.app?.key !== app) throw new Error('Frontend identity drift')
          if (JSON.stringify(artifactInventory(roots[app])) !== JSON.stringify(entry.artifacts)) throw new Error('Frontend artifact drift')
        }
        frontends = state.frontends
      }
    } catch { return { mode: 'full', apps: [], reasons: ['frontend-state-invalid'] } }
  }
  const plan = planFrontendRelease(baseline, candidate, readJson(path.join(candidateRoot, 'packages/shared/src/app-manifest.json')))
  if (plan.apps.includes('stoka') && (!roots.stoka || !existsSync(roots.stoka))) return { mode: 'full', apps: [], reasons: ['stoka-static-baseline-unavailable'] }
  return { ...plan, runtimeCommit: runtime.commit, expectedFrontendCommits: Object.fromEntries(plan.apps.map((app) => [app, frontends[app]?.commit ?? runtime.commit])) }
}

export function artifactInventory(root, { ignoreBackupMarker = false } = {}) {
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
  if (!files['index.html'] || !files['release-metadata.json']) throw new Error('Missing static release identity or HTML')
  return files
}

export function validateWebRoot(live, reserved) {
  if (!path.isAbsolute(live) || path.normalize(live) !== live || live === '/' || lstatSync(live).isSymbolicLink()) throw new Error('Unsafe static root')
  const actual = realpathSync(live)
  if (actual !== live) throw new Error('Static root or parent is a symlink')
  for (const item of reserved.filter(Boolean)) {
    const other = existsSync(item) ? realpathSync(item) : path.resolve(item)
    if (actual === other || actual.startsWith(`${other}/`) || other.startsWith(`${actual}/`)) throw new Error('Static root overlaps another reserved resource')
  }
  artifactInventory(live)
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
  function matches(directory, expected, backup = false) {
    try { return JSON.stringify(artifactInventory(directory, { ignoreBackupMarker: backup })) === JSON.stringify(expected) } catch { return false }
  }
  return {
    ...pending, releaseId,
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
  if (command === 'plan') console.log(JSON.stringify(selectPlan(...values)))
  else if (command === 'inspect-pending') console.log(JSON.stringify(inspectPending(values[0]), null, 2))
  else if (command === 'paths') validateWebRoot(values[0], values.slice(1))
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
  else if (command === 'compare') {
    if (JSON.stringify(artifactInventory(values[0])) !== JSON.stringify(readJson(values[1]))) throw new Error('Static backup/candidate checksum mismatch')
  } else if (command === 'public') verifyPublic(...values)
  else if (command === 'public-identity') verifyPublicIdentity(...values)
  else if (command === 'pending') {
    const [file, rollbackRoot, state, ...entries] = values
    const surfaces = parseSurfaces(entries)
    atomicJson(file, { schemaVersion: 2, surfaces, rollbackRoot, state })
  } else if (command === 'restore-state') {
    if (values[1]) atomicJson(values[0], readJson(values[1]))
    else if (existsSync(values[0])) {
      unlinkSync(values[0])
      const directory = openSync(path.dirname(values[0]), 'r')
      try { fsyncSync(directory) } finally { closeSync(directory) }
    }
  }
  else if (command === 'state') {
    const [file, candidateFile, runtimeCommit, runtimeRelease, ...entries] = values
    const surfaces = parseSurfaces(entries)
    const inventory = validateInventory(readJson(candidateFile))
    let frontends = {}
    if (existsSync(file)) {
      const previous = readJson(file)
      if (previous.runtimeCommit === runtimeCommit && previous.runtimeRelease === runtimeRelease) frontends = previous.frontends ?? {}
    }
    for (const { app, backup, live } of surfaces) frontends[app] = { commit: inventory.commit, backup, live, artifacts: artifactInventory(live) }
    atomicJson(file, { schemaVersion: 1, runtimeCommit, runtimeRelease, inventory, frontends, lastFrontendRelease: { apps: surfaces.map(({ app }) => app), commit: inventory.commit, surfaces } })
  } else if (command === 'result') {
    const lines = readFileSync(values[0], 'utf8').split('\n').filter((line) => line.startsWith('TRADA_DEPLOY_RESULT '))
    if (lines.length !== 1) throw new Error('Remote release result is missing or ambiguous; inspect the committed server state before retrying')
    const match = /^TRADA_DEPLOY_RESULT (full|frontend) (-|[a-z,]+) ([0-9a-f]{40})$/.exec(lines[0])
    if (!match || match[3] !== values[1] || (match[1] === 'full') !== (match[2] === '-')) throw new Error('Remote release result does not match the confirmed release')
    if (match[1] === 'frontend') {
      const apps = match[2].split(',')
      if (apps.some((app) => !isFrontendApp(app)) || new Set(apps).size !== apps.length) throw new Error('Invalid remote frontend scope')
    }
    console.log(match[2])
  } else throw new Error(`Unknown artifact operation: ${command}`)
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
