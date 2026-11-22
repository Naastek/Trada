#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

const phases = ['prepared', 'initializing', 'validating', 'active', 'recovery-required']
const transitions = { prepared: ['initializing', 'recovery-required'], initializing: ['validating', 'recovery-required'], validating: ['active', 'recovery-required'], active: ['recovery-required', 'prepared'], 'recovery-required': ['validating', 'prepared'] }
const present = file => { try { fs.lstatSync(file); return true } catch (error) { if (error.code === 'ENOENT') return false; throw error } }
const hex = /^[a-f0-9]{64}$/
export function canonicalPath(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw new Error('Absolute path required')
  return fs.existsSync(value) ? fs.realpathSync(value) : path.join(fs.realpathSync(path.dirname(value)), path.basename(value))
}
export function readJournal(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
  let j
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o022)) throw new Error('Unsafe journal file')
    j = JSON.parse(fs.readFileSync(fd, 'utf8'))
    const after = fs.lstatSync(file)
    if (after.dev !== stat.dev || after.ino !== stat.ino || after.isSymbolicLink()) throw new Error('Journal changed while reading')
  } finally { fs.closeSync(fd) }
  if (j.schemaVersion !== 1 || !phases.includes(j.phase) || !/^[a-f0-9]{40}$/.test(j.commit) || !hex.test(j.sourceIdentity) || !hex.test(j.backupDigest) || !Array.isArray(j.history) || !j.history.length) throw new Error('Invalid cutover journal')
  if (j.runtimeMode !== undefined && !['read-model', 'primary'].includes(j.runtimeMode)) throw new Error('Invalid cutover runtime mode')
  if (j.history[0]?.phase !== 'prepared' || j.history.at(-1)?.phase !== j.phase) throw new Error('Invalid phase history')
  for (let i = 1; i < j.history.length; i++) if (!transitions[j.history[i - 1].phase]?.includes(j.history[i].phase)) throw new Error('Invalid phase history')
  for (const key of ['releasePath', 'previousRelease', 'sqlitePath']) if (canonicalPath(j[key]) !== j[key]) throw new Error('Journal path identity changed')
  return j
}
function sync(file) { const fd = fs.openSync(file, 'r'); try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) } }
function persist(file, j) {
  const temporary = `${file}.${randomUUID()}.tmp`
  fs.writeFileSync(temporary, `${JSON.stringify(j, null, 2)}\n`, { flag: 'wx', mode: 0o644 })
  fs.chmodSync(temporary, 0o644)
  sync(temporary)
  fs.renameSync(temporary, file)
  sync(path.dirname(file))
}
function locked(file, fn) {
  if (!path.isAbsolute(file) || fs.realpathSync(path.dirname(file)) !== path.dirname(file)) throw new Error('Journal must use real absolute parent')
  const lock = `${file}.lock`
  fs.mkdirSync(lock, { mode: 0o700 })
  try { return fn() } finally { fs.rmdirSync(lock) }
}
export function prepare(file, binding) {
  return locked(file, () => {
    const normalized = { commit: binding.commit, sourceIdentity: binding.sourceIdentity, backupDigest: binding.backupDigest,
      releasePath: canonicalPath(binding.releasePath), previousRelease: canonicalPath(binding.previousRelease), sqlitePath: canonicalPath(binding.sqlitePath) }
    if (!/^[a-f0-9]{40}$/.test(normalized.commit) || !hex.test(normalized.sourceIdentity) || !hex.test(normalized.backupDigest)) throw new Error('Invalid binding digest')
    if (releaseIdentity(normalized.releasePath).commit !== normalized.commit) throw new Error('Candidate metadata mismatch')
    if (present(file)) {
      const old = readJournal(file)
      for (const [key, value] of Object.entries(normalized)) if (old[key] !== value) throw new Error(`Cutover binding mismatch: ${key}`)
      return old
    }
    const j = { schemaVersion: 1, ...normalized, phase: 'prepared', history: [{ phase: 'prepared', at: new Date().toISOString() }] }
    persist(file, j); return j
  })
}
export function prepareNext(file, binding, expectedCommit) {
  return locked(file, () => {
    const j = readJournal(file)
    if (j.phase !== 'active' || j.commit !== expectedCommit) throw new Error('Upgrade requires matching active candidate')
    if (binding.sourceIdentity !== j.sourceIdentity || canonicalPath(binding.sqlitePath) !== j.sqlitePath) throw new Error('Upgrade cannot change source or database')
    const release = releaseIdentity(binding.releasePath)
    if (release.commit !== binding.commit || binding.commit === j.commit || release.root === j.releasePath || !hex.test(binding.backupDigest)) throw new Error('Upgrade requires distinct verified candidate and backup digest')
    const previousBinding = { commit: j.commit, releasePath: j.releasePath, sourceIdentity: j.sourceIdentity, sqlitePath: j.sqlitePath, backupDigest: j.backupDigest }
    j.previousBindings = [...(j.previousBindings ?? []), previousBinding]
    j.previousRelease = j.scopedBackup ? canonicalPath(binding.previousRelease) : j.releasePath
    delete j.scopedBackup
    j.releasePath = release.root; j.commit = binding.commit; j.backupDigest = binding.backupDigest
    j.phase = 'prepared'; j.history.push({ phase: 'prepared', at: new Date().toISOString(), previousBinding })
    persist(file, j); return j
  })
}
// The scoped controller has stopped Folio and durably recorded its rollback
// state. Keep the active mode and source identity while changing the code binding.
export function rebindScopedRelease(file, previous, candidate, backupDigest) {
  return locked(file, () => {
    const j = readJournal(file)
    const release = releaseIdentity(candidate)
    if (j.phase !== 'active' || j.commit !== previous.commit || j.releasePath !== previous.releasePath
      || release.commit === j.commit || release.root !== candidate
      || path.dirname(candidate) !== path.dirname(j.releasePath)
      || candidate === j.releasePath || !hex.test(backupDigest)) throw new Error('Invalid scoped Folio binding')
    persist(file, { ...j, previousRelease: j.releasePath, releasePath: release.root, commit: release.commit, backupDigest, scopedBackup: true })
  })
}

export function restoreScopedRelease(file, snapshot, candidate) {
  return locked(file, () => {
    const current = readJournal(file)
    const previous = readJournal(snapshot)
    if (previous.phase !== 'active' || current.phase !== 'active'
      || previous.sourceIdentity !== current.sourceIdentity || previous.sqlitePath !== current.sqlitePath
      || previous.runtimeMode !== current.runtimeMode) throw new Error('Invalid scoped Folio rollback state')
    if (JSON.stringify(current) === JSON.stringify(previous)) return
    const release = releaseIdentity(candidate)
    if (!current.scopedBackup || current.releasePath !== release.root || current.commit !== release.commit
      || current.previousRelease !== previous.releasePath) throw new Error('Scoped Folio rollback candidate mismatch')
    persist(file, previous)
  })
}

export function prepareFailedCommit(file, binding, expectedCommit) {
  return locked(file, () => {
    const j = readJournal(file)
    if (j.phase !== 'recovery-required' || j.commit !== expectedCommit) throw new Error('Recovery requires matching failed candidate')
    if (binding.sourceIdentity !== j.sourceIdentity || canonicalPath(binding.sqlitePath) !== j.sqlitePath ||
      canonicalPath(binding.previousRelease) !== j.previousRelease) throw new Error('Recovery cannot change source, database or prior release')
    const release = releaseIdentity(binding.releasePath)
    if (release.commit !== binding.commit || binding.commit === j.commit || release.root === j.releasePath ||
      !hex.test(binding.backupDigest) || binding.backupDigest === j.backupDigest) {
      throw new Error('Recovery requires distinct verified candidate and fresh backup digest')
    }
    const failedBinding = { commit: j.commit, releasePath: j.releasePath, sourceIdentity: j.sourceIdentity,
      sqlitePath: j.sqlitePath, backupDigest: j.backupDigest, phase: j.phase }
    j.previousBindings = [...(j.previousBindings ?? []), failedBinding]
    // The logical current remains the old release until a healthy recovery
    // commits it. A second failed candidate must still bind that same current.
    j.releasePath = release.root; j.commit = binding.commit; j.backupDigest = binding.backupDigest
    j.phase = 'prepared'
    j.history.push({ phase: 'prepared', at: new Date().toISOString(), failedBinding })
    persist(file, j)
    return j
  })
}
export function recovery(file) {
  return locked(file, () => {
    const j = readJournal(file)
    if (j.phase === 'recovery-required') return j
    j.phase = 'recovery-required'; j.history.push({ phase: 'recovery-required', at: new Date().toISOString() })
    persist(file, j); return j
  })
}
export function advance(file, expected, next) {
  return locked(file, () => {
    const j = readJournal(file)
    if (j.phase === next) return j
    if (j.phase !== expected) throw new Error('Cutover phase changed')
    const allowed = transitions
    if (next === 'prepared' || !allowed[j.phase].includes(next)) throw new Error('Invalid phase transition')
    if (next === 'active' && j.runtimeMode === 'primary') j.primaryBackupInitialized = true
    j.phase = next; j.history.push({ phase: next, at: new Date().toISOString() }); persist(file, j); return j
  })
}
export function releaseIdentity(release) {
  const root = canonicalPath(release)
  const metadata = JSON.parse(fs.readFileSync(path.join(root, '.trada-release.json'), 'utf8'))
  if (metadata.source?.dirty !== false || !/^[a-f0-9]{40}$/.test(metadata.source?.commit)) throw new Error('Invalid release identity')
  return { root, commit: metadata.source.commit }
}
export function assertStart(file, binding) {
  if (binding.mode !== 'legacy' && binding.mode !== 'read-model' && binding.mode !== 'primary') throw new Error('Invalid runtime mode')
  if (!present(file)) { if (binding.mode === 'legacy') return; throw new Error('Read-model journal missing') }
  const j = readJournal(file)
  if (binding.mode === 'legacy') {
    if (j.phase !== 'prepared' || j.history.some(entry => entry.phase !== 'prepared')) throw new Error('Legacy writer is fenced')
    return
  }
  if (binding.mode !== (j.runtimeMode ?? 'read-model')) throw new Error('Runtime mode differs from durable cutover')
  if (!['initializing', 'validating', 'active'].includes(j.phase)) throw new Error('Read-model startup not permitted')
  const actual = releaseIdentity(binding.releasePath)
  if (actual.commit !== j.commit || actual.root !== j.releasePath) throw new Error('Actual release identity mismatch')
  for (const key of ['commit', 'sourceIdentity']) if (binding[key] !== j[key]) throw new Error(`Startup binding mismatch: ${key}`)
  for (const key of ['releasePath', 'sqlitePath']) if (canonicalPath(binding[key]) !== j[key]) throw new Error(`Startup binding mismatch: ${key}`)
  return j
}
function safeUnitPath(value) {
  if (typeof value !== 'string' || !/^\/[A-Za-z0-9_./-]+$/.test(value) || path.normalize(value) !== value) throw new Error('Unsafe systemd path')
  return value
}
// The injected boundary is for in-process fixtures only; the CLI always uses root.
export function secureDirectory(directory, trust = { root: '/', uid: 0, gid: 0 }) {
  safeUnitPath(directory)
  const base = path.resolve(trust.root)
  if (directory !== base && !directory.startsWith(base === '/' ? '/' : `${base}/`)) throw new Error('Outside trusted installation root')
  const check = target => {
    const st = fs.lstatSync(target)
    if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== trust.uid || st.gid !== trust.gid || (st.mode & 0o022)) throw new Error('Unsafe installation directory')
  }
  check(base)
  let current = base
  for (const part of path.relative(base, directory).split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    if (!present(current)) { fs.mkdirSync(current, { mode: 0o755 }); fs.chownSync(current, trust.uid, trust.gid); fs.chmodSync(current, 0o755); sync(path.dirname(current)) }
    check(current)
  }
}
function safeInstallTarget(file, trust) {
  safeUnitPath(file); secureDirectory(path.dirname(file), trust)
  if (present(file)) {
    const st = fs.lstatSync(file)
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.uid !== trust.uid || st.gid !== trust.gid || (st.mode & 0o022)) throw new Error('Unsafe installation target')
  }
}
function installFile(file, contents, trust) {
  safeInstallTarget(file, trust)
  const temporary = `${file}.${randomUUID()}.tmp`
  const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600)
  try { fs.writeFileSync(fd, contents); fs.fchownSync(fd, trust.uid, trust.gid); fs.fchmodSync(fd, 0o644); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  safeInstallTarget(file, trust)
  fs.renameSync(temporary, file); sync(path.dirname(file))
}
export function installFence(options, trust = { root: '/', uid: 0, gid: 0 }) {
  const { journal, guard, dropIn, runtimeEnv, database, source } = options
  for (const file of [journal, guard, dropIn, runtimeEnv, database]) safeUnitPath(file)
  if (new Set([journal, guard, dropIn, runtimeEnv, database]).size !== 5) throw new Error('Installation paths must be distinct')
  for (const file of [journal, guard, dropIn, runtimeEnv]) safeInstallTarget(file, trust)
  return locked(journal, () => {
    const j = readJournal(journal)
    if (j.sqlitePath !== canonicalPath(database) || j.sourceIdentity !== source) throw new Error('Fence binding mismatch')
    const mode = j.runtimeMode ?? 'read-model'
    const environment = `FOLIO_RUNTIME_MODE=${mode}\nFOLIO_BACKGROUND_MODE=active\nFOLIO_READ_MODEL_JOURNAL=${journal}\n`
    const drop = `[Service]\nEnvironmentFile=${runtimeEnv}\nExecStartPre=/usr/bin/node ${guard} assert-start --journal ${journal} --mode ${mode} --database ${database} --source ${source}\n`
    // Install the enforcing drop-in last; the caller reloads systemd before initialization.
    installFile(guard, fs.readFileSync(fileURLToPath(import.meta.url)), trust)
    installFile(runtimeEnv, environment, trust)
    installFile(dropIn, drop, trust)
  })
}
function main(args) {
  const [command, ...rest] = args; const options = {}
  for (let i = 0; i < rest.length; i += 2) { if (!rest[i].startsWith('--') || !rest[i + 1] || options[rest[i].slice(2)]) throw new Error('Invalid arguments'); options[rest[i].slice(2)] = rest[i + 1] }
  const accepted = { 'secure-directory': ['directory'], 'install-fence': ['journal', 'guard', 'drop-in', 'runtime-env', 'database', 'source'], prepare: ['journal', 'release', 'previous', 'commit', 'database', 'source', 'backup'], 'prepare-next': ['journal', 'release', 'previous', 'commit', 'database', 'source', 'backup', 'expected-commit'], 'prepare-failed-commit': ['journal', 'release', 'previous', 'commit', 'database', 'source', 'backup', 'expected-commit'], recovery: ['journal'], inspect: ['journal'], 'inspect-recovery': ['journal'], verify: ['journal'], advance: ['journal', 'expected', 'phase'], 'assert-start': ['journal', 'mode', 'database', 'source', 'release', 'commit'] }
  if (!accepted[command] || Object.keys(options).some(key => !accepted[command].includes(key))) throw new Error('Unsupported command or option')
  const file = options.journal
  const binding = { commit: options.commit, releasePath: options.release, previousRelease: options.previous, sqlitePath: options.database, sourceIdentity: options.source, backupDigest: options.backup, mode: options.mode, retainedPath: options.retained }
  if (command === 'secure-directory') { if (process.getuid?.() !== 0) throw new Error('Root installation required'); secureDirectory(options.directory) }
  else if (command === 'install-fence') { if (process.getuid?.() !== 0) throw new Error('Root installation required'); installFence({ journal: file, guard: options.guard, dropIn: options['drop-in'], runtimeEnv: options['runtime-env'], database: options.database, source: options.source }) }
  else if (command === 'prepare') prepare(file, binding)
  else if (command === 'prepare-next') prepareNext(file, binding, options['expected-commit'])
  else if (command === 'prepare-failed-commit') prepareFailedCommit(file, binding, options['expected-commit'])
  else if (command === 'recovery') recovery(file)
  else if (command === 'inspect') { const { phase, commit, releasePath } = readJournal(file); process.stdout.write(`${JSON.stringify({ phase, commit, releasePath })}\n`); return }
  else if (command === 'inspect-recovery') { const { phase, commit, releasePath, previousRelease } = readJournal(file); process.stdout.write(`${JSON.stringify({ phase, commit, releasePath, previousRelease })}\n`); return }
  else if (command === 'advance') advance(file, options.expected, options.phase)
  else if (command === 'assert-start') {
    binding.releasePath = process.cwd()
    if (binding.mode === 'read-model' || binding.mode === 'primary') binding.commit = releaseIdentity(binding.releasePath).commit
    assertStart(file, binding)
  }
  else if (command === 'verify') readJournal(file)
  else throw new Error('Expected prepare, prepare-next, advance, assert-start or verify')
  process.stdout.write('folio-read-model-cutover: verified\n')
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(process.argv.slice(2)) } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1 }
}
