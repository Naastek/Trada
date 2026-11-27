import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { captureFolioFence, capturePrivilegedFolioFence, configuredSourceIdentity, recoveryCompatibility } from './folio-runtime-fence.mjs'

export const backendApps = ['formdesk', 'stoka', 'seal', 'expenses', 'richer', 'calculator', 'folio', 'buttercheck', 'label', 'pacta']
export const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
const command = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim()

export function assertReleaseRoot(root, commit) {
  if (!path.isAbsolute(root) || realpathSync(root) !== root || !/^[0-9a-f]{40}$/.test(commit)) throw new Error('Invalid backend release root or commit')
  const identity = json(path.join(root, '.trada-release.json'))
  if (identity.source?.commit !== commit || identity.source?.dirty !== false) throw new Error('Backend release identity mismatch')
}

// Hash the delivered App and its workspace runtime dependencies, never databases,
// env contents, node_modules caches, or unrelated Apps.
export function backendArtifacts(root, app) {
  if (!backendApps.includes(app)) throw new Error('Unknown business backend')
  const files = {}
  function visit(relative) {
    const filename = path.join(root, relative)
    const stat = lstatSync(filename)
    if (stat.isSymbolicLink()) throw new Error('Backend artifact cannot be a symlink')
    if (stat.isDirectory()) {
      for (const name of readdirSync(filename).sort()) visit(`${relative}/${name}`)
    } else if (stat.isFile()) files[relative] = hash(readFileSync(filename))
    else throw new Error('Unsupported backend artifact')
  }
  visit('package-lock.json')
  visit('package.json')
  const visited = new Set()
  function workspace(relative, output) {
    if (visited.has(relative)) return
    visited.add(relative)
    visit(`${relative}/package.json`)
    visit(`${relative}/${output}`)
    const pkg = json(path.join(root, relative, 'package.json'))
    for (const [name, version] of Object.entries(pkg.dependencies ?? {})) {
      if (!name.startsWith('@trada/')) continue
      if (!version.startsWith('file:')) throw new Error('Unknown backend workspace dependency')
      const target = path.relative(root, path.resolve(root, relative, version.slice(5)))
      if (!/^(?:packages\/(?:formdesk-domain|logistics-pdf-renderer|document-text|feishu-identity|trada-core-db)|trada\/foundation\/(?:shared|contracts|backend-kit))$/.test(target)) throw new Error('Backend dependency outside approved packages')
      workspace(target, 'dist')
    }
  }
  workspace(`backend/apps/${app}`, 'dist-server')
  if (!files[`backend/apps/${app}/dist-server/server/index.js`]) throw new Error('Backend entrypoint missing')
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)))
}

const runtimeConfigKeys = ['backupDir', 'capabilityEnvFile', 'envFile', 'imageName', 'project', 'sqlitePath', 'staticParent', 'storageDir', 'unitDir']

function safeConfig(app, config) {
  if (!backendApps.includes(app) || !config || typeof config !== 'object' || Array.isArray(config)
    || JSON.stringify(Object.keys(config).sort()) !== JSON.stringify(runtimeConfigKeys.filter(key => key !== 'capabilityEnvFile' || 'capabilityEnvFile' in config))) throw new Error('Invalid backend runtime configuration')
  for (const key of ['unitDir', 'envFile', 'sqlitePath', 'staticParent', 'storageDir', 'backupDir']) {
    if (typeof config[key] !== 'string' || (config[key] && !path.isAbsolute(config[key]))) throw new Error('Invalid backend runtime configuration')
  }
  for (const key of ['project', 'imageName']) {
    if (typeof config[key] !== 'string') throw new Error('Invalid backend runtime configuration')
  }
  if (config.capabilityEnvFile !== undefined && (typeof config.capabilityEnvFile !== 'string' || config.capabilityEnvFile && !path.isAbsolute(config.capabilityEnvFile))) throw new Error('Invalid capability environment path')
  if (!path.isAbsolute(config.unitDir)) throw new Error('Invalid backend runtime configuration')
  if (config.project && !/^[a-z0-9][a-z0-9_-]*$/.test(config.project)) throw new Error('Invalid compose project')
  if (['stoka', 'richer'].includes(app)) {
    if (!config.envFile || !config.project || !config.imageName || config.sqlitePath) throw new Error('Invalid compose backend configuration')
    if (app === 'stoka' && (!config.staticParent || config.storageDir || config.backupDir)) throw new Error('Invalid Stoka runtime configuration')
    if (app === 'richer' && (config.staticParent || !config.storageDir || !config.backupDir)) throw new Error('Invalid Richer runtime configuration')
  } else if (app === 'buttercheck' && !config.capabilityEnvFile) {
    if (config.envFile || config.project || config.staticParent || config.imageName || config.sqlitePath || config.storageDir || config.backupDir) throw new Error('Invalid stateless systemd backend configuration')
  } else if (app === 'pacta') {
    if (config.project || config.staticParent || config.imageName || config.backupDir || config.sqlitePath || !config.envFile || !config.storageDir) throw new Error('Invalid Core PG systemd backend configuration')
  } else {
    if (config.project || config.staticParent || config.imageName || config.backupDir || !config.sqlitePath || !config.storageDir) throw new Error('Invalid systemd backend configuration')
    if (['calculator', 'buttercheck'].includes(app) ? config.envFile : !config.envFile) throw new Error('Invalid systemd env configuration')
  }
}

export function assertRuntimeConfig(app, expected, actual) {
  safeConfig(app, expected)
  safeConfig(app, actual)
  const ordered = (config) => Object.fromEntries(runtimeConfigKeys.map((key) => [key, config[key] ?? '']))
  if (JSON.stringify(ordered(actual)) !== JSON.stringify(ordered(expected))) throw new Error(`Backend controller configuration drift: ${app}; full release required`)
}

const systemdEscape = (value) => value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
function assertDirective(contents, directive) {
  if ((contents.split('\n').filter((line) => line === directive)).length !== 1) throw new Error('Backend systemd configuration does not match the recorded controller configuration')
}

function assertSystemdConfig(contents, app, config) {
  if (config.capabilityEnvFile) assertDirective(contents, `EnvironmentFile=${systemdEscape(config.capabilityEnvFile)}`)
  if (app === 'buttercheck') {
    assertDirective(contents, 'Environment=NODE_ENV=production')
    assertDirective(contents, 'Environment=HOST=127.0.0.1')
    assertDirective(contents, 'Environment=PORT=8798')
    assertDirective(contents, 'Environment=PLATFORM_AUTH_MODE=required')
    assertDirective(contents, 'Environment=PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176')
    assertDirective(contents, 'Environment=PLATFORM_SESSION_COOKIE_NAME=passauth_session')
    assertDirective(contents, 'Environment=BUTTERCHECK_MAX_MEMORY_MIB=256')
    assertDirective(contents, config.capabilityEnvFile ? `ReadWritePaths="${systemdEscape(config.storageDir)}" /tmp` : 'ReadWritePaths=/tmp')
    if (config.capabilityEnvFile) assertDirective(contents, `Environment="SQLITE_PATH=${systemdEscape(config.sqlitePath)}"`)
    assertDirective(contents, 'MemoryMax=1024M')
    assertDirective(contents, 'MemorySwapMax=0')
    assertDirective(contents, 'LimitCORE=0')
    if (!config.capabilityEnvFile && /^EnvironmentFile=|^Environment="SQLITE_PATH=/m.test(contents)) throw new Error('Backend systemd configuration does not match the recorded controller configuration')
    return
  }
  if (app === 'pacta') {
    assertDirective(contents, 'Environment=NODE_ENV=production')
    assertDirective(contents, 'Environment=HOST=127.0.0.1')
    assertDirective(contents, 'Environment=PORT=8800')
    assertDirective(contents, 'Environment=PLATFORM_AUTH_MODE=required')
    assertDirective(contents, 'Environment=PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176')
    assertDirective(contents, 'Environment=PLATFORM_SESSION_COOKIE_NAME=passauth_session')
    assertDirective(contents, `Environment="PACTA_STORAGE_DIR=${systemdEscape(config.storageDir)}"`)
    assertDirective(contents, `EnvironmentFile=${systemdEscape(config.envFile)}`)
    const pactaRoot = systemdEscape(path.dirname(config.storageDir))
    const rwLines = contents.split('\n').filter((line) => line.startsWith(`ReadWritePaths="${pactaRoot}" `) && line.endsWith(' /tmp'))
    if (rwLines.length !== 1) throw new Error('Backend systemd configuration does not match the recorded controller configuration')
    return
  }
  assertDirective(contents, `Environment="SQLITE_PATH=${systemdEscape(config.sqlitePath)}"`)
  if (app === 'calculator') {
    if (!config.capabilityEnvFile && /^EnvironmentFile=/m.test(contents)) throw new Error('Backend systemd configuration does not match the recorded controller configuration')
  } else {
    assertDirective(contents, `EnvironmentFile=${['formdesk', 'seal'].includes(app) ? '-' : ''}${systemdEscape(config.envFile)}`)
  }
  if (app === 'seal') assertDirective(contents, `Environment="SEAL_STORAGE_DIR=${systemdEscape(config.storageDir)}"`)
  if (app === 'expenses') assertDirective(contents, `Environment="EXPENSES_STORAGE_DIR=${systemdEscape(config.storageDir)}"`)
  const writable = app === 'formdesk' || app === 'calculator' || app === 'folio' || app === 'label'
    ? `ReadWritePaths="${systemdEscape(config.storageDir)}" /tmp`
    : `ReadWritePaths="${systemdEscape(path.dirname(config.sqlitePath))}" "${systemdEscape(config.storageDir)}" /tmp`
  assertDirective(contents, writable)
}

export function composeArgs(root, app, config) {
  if (!['stoka', 'richer'].includes(app)) throw new Error('Unknown container backend')
  safeConfig(app, config)
  const env = app === 'stoka' ? [`STOKA_STATIC_PARENT=${config.staticParent}`] : [`RICHER_APP_IMAGE=${config.imageName}`]
  const commit = json(path.join(root, '.trada-release.json')).source?.commit
  if (!/^[a-f0-9]{40}$/.test(commit ?? '')) throw new Error('Invalid compose release identity')
  return ['env', `TRADA_RELEASE_COMMIT=${commit}`, ...env, 'docker', 'compose', '-p', config.project, '--env-file', config.envFile, '-f', path.join(root, `backend/apps/${app}/docker-compose.yml`)]
}

export function captureBackend(root, app, commit, config, run = command, { fenceUid } = {}) {
  if (!backendApps.includes(app)) throw new Error('Unknown backend')
  assertReleaseRoot(root, commit)
  safeConfig(app, config)
  const envHash = config.envFile ? hash(run('sudo', ['cat', '--', config.envFile])) : null
  const capabilityEnvHash = config.capabilityEnvFile ? { capabilityEnvHash: hash(run('sudo', ['cat', '--', config.capabilityEnvFile])) } : {}
  if (['stoka', 'richer'].includes(app)) {
    const args = composeArgs(root, app, config)
    const container = run('sudo', [...args, 'ps', '-q', 'app'])
    if (!/^[a-f0-9]{12,64}$/.test(container)) throw new Error('Expected one running App container')
    const inspected = JSON.parse(run('sudo', ['docker', 'inspect', container]))[0]
    if (!inspected?.State?.Running || !/^sha256:[a-f0-9]{64}$/.test(inspected.Image)) throw new Error('Backend container is not running')
    const image = JSON.parse(run('sudo', ['docker', 'image', 'inspect', inspected.Image]))[0]
    if (image?.Config?.Labels?.['org.opencontainers.image.revision'] !== commit) throw new Error('Backend image does not match source commit')
    const configuration = run('sudo', [...args, 'config', '--format', 'json'])
    return { kind: 'compose', root, commit, config, envHash, image: inspected.Image, composeHash: hash(configuration) }
  }
  const service = ['folio', 'buttercheck', 'label', 'pacta'].includes(app) ? `trada-${app}` : app
  const unit = path.join(config.unitDir, `${service}.service`)
  if (!lstatSync(unit).isFile() || realpathSync(unit) !== unit) throw new Error('Backend unit must be a real regular file')
  const unitContents = readFileSync(unit, 'utf8')
  assertSystemdConfig(unitContents, app, config)
  const property = (name) => run('sudo', ['systemctl', 'show', `${service}.service`, `--property=${name}`, '--value'])
  if (property('FragmentPath') !== unit || property('WorkingDirectory') !== root) throw new Error('Backend systemd topology drift; full release required')
  const dropIns = property('DropInPaths')
  if (dropIns && app !== 'folio') throw new Error('Backend systemd topology drift: unknown drop-in')
  const readModelFence = !dropIns ? null : fenceUid === undefined
    ? capturePrivilegedFolioFence(root, commit, config, run)
    : captureFolioFence(root, commit, config, unitContents, property, {
      expectedUid: fenceUid, readSourceIdentity: (primaryBackupInitialized) => configuredSourceIdentity(root, config.envFile, run, primaryBackupInitialized),
    })
  if (property('ActiveState') !== 'active') throw new Error('Backend service is not active')
  const pid = property('MainPID')
  if (!/^[1-9][0-9]*$/.test(pid) || run('sudo', ['readlink', '-f', `/proc/${pid}/cwd`]) !== root) throw new Error('Running backend process does not use the recorded release')
  return { kind: 'systemd', root, commit, config, envHash, ...capabilityEnvHash, unitHash: hash(unitContents), artifacts: backendArtifacts(root, app), ...(readModelFence ? { readModelFence } : {}) }
}

export function verifyBackendEntries(entries, deployRoot, run = command, options = {}) {
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw new Error('Invalid backend state')
  for (const [app, expected] of Object.entries(entries)) {
    if (!backendApps.includes(app) || !expected || typeof expected.root !== 'string'
      || path.dirname(expected.root) !== path.join(deployRoot, 'releases')) throw new Error('Backend state points outside release storage')
    const actual = captureBackend(expected.root, app, expected.commit, expected.config, run, options)
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`Backend runtime drift: ${app}`)
  }
}

export function directBackendExecStart(app) {
  return `ExecStart=/usr/bin/node ./backend/apps/${app}/dist-server/server/index.js`
}

export function legacyBackendExecStart(app) {
  return `ExecStart=/usr/bin/npm --workspace ./backend/apps/${app} run start`
}

export function rewriteBackendUnit(contents, app, previousRoot, candidateRoot) {
  if (!backendApps.includes(app) || ['stoka', 'richer'].includes(app)
    || ![previousRoot, candidateRoot].every((root) => path.isAbsolute(root) && !/[\s%"\\]/.test(root))) throw new Error('Unsafe systemd release path')
  const directories = contents.match(/^WorkingDirectory=.*$/gm) ?? []
  const execStarts = contents.match(/^ExecStart=.*$/gm) ?? []
  const direct = directBackendExecStart(app)
  const legacy = legacyBackendExecStart(app)
  const hasDirect = execStarts.includes(direct)
  const hasLegacy = execStarts.includes(legacy)
  if (directories.length !== 1 || directories[0] !== `WorkingDirectory=${previousRoot}`
    || execStarts.length !== 1 || (!hasDirect && !hasLegacy)) throw new Error('Unrecognized backend service unit; full release required')
  let updated = contents.replace(`WorkingDirectory=${previousRoot}`, `WorkingDirectory=${candidateRoot}`)
  if (hasLegacy) updated = updated.replace(legacy, direct)
  return updated
}

export function readBackends(runtimeRoot, state) {
  const filename = path.join(runtimeRoot, '.trada-backends.json')
  let entries = {}
  if (existsSync(filename)) {
    const base = json(filename)
    if (base.schemaVersion !== 1 || !base.backends) throw new Error('Invalid backend baseline')
    if (base.recoveryCompatibility && (JSON.stringify(base.recoveryCompatibility) !== JSON.stringify(recoveryCompatibility) || !base.backends.folio?.readModelFence)) throw new Error('Unknown recovery backend compatibility')
    entries = base.backends
  }
  return { ...entries, ...(state?.backends ?? {}) }
}
