import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync, writeFileSync, fsyncSync, openSync, closeSync } from 'node:fs'
import path from 'node:path'
import { readJournal, assertStart, releaseIdentity, rebindScopedRelease, restoreScopedRelease, installFence } from './folio-read-model-cutover.mjs'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const check = (ok, label) => { if (!ok) throw new Error(`Folio runtime fence: ${label}`) }
export const recoveryCompatibility = { adapter: 'folio-persistent-fence-recovery-v1', requiredVerifier: 'fence-aware-backend-baseline', legacyVerifier: 'must-reject-folio-drop-in' }
function regular(file, uid) {
  const stat = lstatSync(file)
  check(stat.isFile() && stat.nlink === 1 && realpathSync(file) === file && stat.uid === uid && !(stat.mode & 0o022), 'unsafe file ownership or topology')
  return readFileSync(file, 'utf8')
}
function directive(text, line) {
  const key = line.startsWith('Environment=') ? line.slice(0, line.indexOf('=', 'Environment='.length)) : line.slice(0, line.indexOf('='))
  check(text.split('\n').filter(value => value.startsWith(key + '=')).length === 1 && text.split('\n').includes(line), 'unit directive mismatch')
}
export function captureFolioFence(root, commit, config, unitContents, property, { expectedUid = 0, readSourceIdentity } = {}) {
  regular(path.join(config.unitDir, 'trada-folio.service'), expectedUid)
  const drop = path.join(config.unitDir, 'trada-folio.service.d/90-read-model-fence.conf')
  check(property('DropInPaths') === drop, 'unknown or additional drop-in')
  const dropText = regular(drop, expectedUid)
  const runtimeMatch = /^\[Service\]\nEnvironmentFile=(\/[^\s%"\\]+\/runtime\.env)\n/.exec(dropText)
  check(runtimeMatch, 'unrecognized runtime environment path')
  const runtimeEnv = runtimeMatch[1], state = path.dirname(runtimeEnv), journalFile = path.join(state, 'pending.json'), installedGuard = path.join(state, 'guard.mjs')
  const stateInfo = lstatSync(state)
  check(stateInfo.isDirectory() && realpathSync(state) === state && stateInfo.uid === expectedUid && !(stateInfo.mode & 0o022), 'unsafe state directory')
  const runtimeText = regular(runtimeEnv, expectedUid), guardText = regular(installedGuard, expectedUid)
  regular(journalFile, expectedUid)
  const journal = readJournal(journalFile)
  check(journal.phase === 'active', 'journal is not active')
  check(typeof readSourceIdentity === 'function' && readSourceIdentity(journal.runtimeMode === 'primary' && journal.primaryBackupInitialized === true) === journal.sourceIdentity, 'configured source identity drift')
  check(hash(guardText) === hash(readFileSync(path.join(root, 'trada/tooling/scripts/ops/folio-read-model-cutover.mjs'))), 'installed guard differs from running release')
  const mode = journal.runtimeMode ?? 'read-model'
  check(runtimeText === `FOLIO_RUNTIME_MODE=${mode}\nFOLIO_BACKGROUND_MODE=active\nFOLIO_READ_MODEL_JOURNAL=${journalFile}\n`, 'runtime environment drift')
  check(dropText === `[Service]\nEnvironmentFile=${runtimeEnv}\nExecStartPre=/usr/bin/node ${installedGuard} assert-start --journal ${journalFile} --mode ${mode} --database ${config.sqlitePath} --source ${journal.sourceIdentity}\n`, 'drop-in directives drift')
  const deployRoot = path.dirname(path.dirname(root))
  check(path.dirname(root) === path.join(deployRoot, 'releases') && path.dirname(journal.previousRelease) === path.dirname(root) && journal.previousRelease !== root, 'release relationship drift')
  const backupManifest = path.join(deployRoot, 'backups', path.basename(root) + (journal.scopedBackup ? '' : '-quiesced'), 'backup-manifest.json')
  check(journal.backupDigest === hash(readFileSync(backupManifest)), 'backup binding drift')
  assertStart(journalFile, { mode, releasePath: root, commit, sqlitePath: config.sqlitePath, sourceIdentity: journal.sourceIdentity })
  for (const line of ['User=ubuntu', 'Group=ubuntu', 'UMask=0077', 'Environment=NODE_ENV=production', 'Environment=HOST=127.0.0.1', 'Environment=PORT=8797', 'Environment=PLATFORM_AUTH_MODE=required', 'Environment=PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176', 'Environment=PLATFORM_SESSION_COOKIE_NAME=passauth_session', 'NoNewPrivileges=true', 'PrivateTmp=true', 'ProtectSystem=full', `WorkingDirectory=${root}`]) directive(unitContents, line)
  const execStarts = unitContents.split('\n').filter(value => value.startsWith('ExecStart='))
  const directExec = 'ExecStart=/usr/bin/node ./backend/apps/folio/dist-server/server/index.js'
  const legacyExec = 'ExecStart=/usr/bin/npm --workspace ./backend/apps/folio run start'
  check(execStarts.length === 1 && (execStarts[0] === directExec || execStarts[0] === legacyExec), 'unit directive mismatch')
  const loadedExec = property('ExecStart')
  const matchesLoaded = execStarts[0] === directExec
    ? loadedExec.includes('/usr/bin/node') && loadedExec.includes('./backend/apps/folio/dist-server/server/index.js')
    : loadedExec.includes('/usr/bin/npm') && loadedExec.includes('--workspace ./backend/apps/folio run start')
  check(matchesLoaded, 'loaded executable drift')
  return { schemaVersion: 1, dropInPaths: [drop], guardPath: installedGuard, guardHash: hash(guardText), runtimeEnvPath: runtimeEnv, runtimeEnvHash: hash(runtimeText), dropInHash: hash(dropText), journalPath: journalFile,
    journalBinding: { commit: journal.commit, releasePath: journal.releasePath, previousRelease: journal.previousRelease, sqlitePath: journal.sqlitePath, sourceIdentity: journal.sourceIdentity, backupDigest: journal.backupDigest, phase: journal.phase } }
}

// All callers (full/App/frontend planning, capture and verification) use this
// narrow read-only boundary; the controller keeps ownership of its output file.
export function capturePrivilegedFolioFence(root, commit, config, run) {
  return JSON.parse(run('sudo', ['node', fileURLToPath(import.meta.url), 'capture', root, commit, JSON.stringify(config)]))
}
export function configuredSourceIdentity(root, envFile, run, primaryBackupInitialized) {
  return run('sudo', ['bash', '-c', `
    set -euo pipefail; set -a; source "$1"; set +a; cd "$2"
    node --input-type=module -e '
      import {loadFeishuConfig} from "./backend/apps/folio/dist-server/server/feishuClient.js";
      import {feishuSourceIdentity} from "./backend/apps/folio/dist-server/server/feishuReadClient.js";
      const mode = process.argv[1] === "true" ? "primary" : undefined;
      console.log(feishuSourceIdentity(loadFeishuConfig(process.env, mode)));
    ' "$3"
  `, 'fence-source', envFile, root, String(primaryBackupInitialized)])
}
function scopedBinding(action, planFile, candidate, run) {
  const plan = JSON.parse(readFileSync(planFile, 'utf8'))
  const entry = plan.expectedBackends?.folio
  const fence = entry?.readModelFence
  check(plan.mode === 'app' && plan.backendApps.includes('folio') && fence, 'missing planned Folio fence')
  const { journalPath, guardPath, runtimeEnvPath, dropInPaths, journalBinding } = fence
  const state = path.dirname(journalPath)
  const deployRoot = path.dirname(path.dirname(entry.root))
  const id = path.basename(candidate)
  check(candidate === path.join(deployRoot, 'releases', id)
    && planFile === path.join(deployRoot, 'rollbacks', id, 'frontend-plan.json'), 'invalid scoped release paths')
  check(journalPath === path.join(state, 'pending.json') && guardPath === path.join(state, 'guard.mjs')
    && runtimeEnvPath === path.join(state, 'runtime.env')
    && dropInPaths.length === 1 && dropInPaths[0] === path.join(entry.config.unitDir, 'trada-folio.service.d/90-read-model-fence.conf'), 'invalid scoped fence paths')
  const snapshot = path.join(path.dirname(planFile), 'folio-journal.previous.json')
  const property = name => run('systemctl', ['show', 'trada-folio.service', `--property=${name}`, '--value'])
  check(property('MainPID') === '0' && ['inactive', 'failed'].includes(property('ActiveState')), 'Folio must be stopped')
  const installOptions = { journal: journalPath, guard: guardPath, dropIn: dropInPaths[0], runtimeEnv: runtimeEnvPath,
    database: entry.config.sqlitePath, source: journalBinding.sourceIdentity }
  if (action === 'rebind') {
    const unit = path.join(entry.config.unitDir, 'trada-folio.service')
    const source = (root, initialized) => configuredSourceIdentity(root, entry.config.envFile, run, initialized)
    const actual = captureFolioFence(entry.root, entry.commit, entry.config, regular(unit, 0), property, {
      readSourceIdentity: initialized => {
        const original = source(entry.root, initialized)
        check(source(candidate, initialized) === original, 'candidate changes configured source')
        return original
      },
    })
    check(JSON.stringify(actual) === JSON.stringify(fence), 'planned fence changed')
    const backupBytes = readFileSync(path.join(deployRoot, 'backups', id, 'backup-manifest.json'))
    const backup = JSON.parse(backupBytes)
    check(backup.operation === `app-deploy:${id}` && backup.artifacts?.folio, 'Folio quiesced backup missing')
    writeFileSync(snapshot, regular(journalPath, 0), { flag: 'wx', mode: 0o600 })
    for (const file of [snapshot, path.dirname(snapshot)]) {
      const fd = openSync(file, 'r')
      try { fsyncSync(fd) } finally { closeSync(fd) }
    }
    rebindScopedRelease(journalPath, journalBinding, candidate, hash(backupBytes))
    installFence(installOptions)
  } else {
    regular(snapshot, 0)
    const previous = readJournal(snapshot)
    check(previous.commit === entry.commit && previous.releasePath === entry.root
      && releaseIdentity(entry.root).commit === entry.commit, 'snapshot does not match planned backend')
    const previousGuard = path.join(entry.root, 'trada/tooling/scripts/ops/folio-read-model-cutover.mjs')
    check(hash(readFileSync(previousGuard)) === fence.guardHash, 'previous guard changed')
    restoreScopedRelease(journalPath, snapshot, candidate)
    run('node', [previousGuard, 'install-fence', '--journal', journalPath, '--guard', guardPath,
      '--drop-in', dropInPaths[0], '--runtime-env', runtimeEnvPath, '--database', installOptions.database, '--source', installOptions.source])
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [mode, root, commit, configuration, ...extra] = process.argv.slice(2)
    const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 10000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    if (['rebind', 'restore'].includes(mode) && !configuration && process.getuid() === 0) {
      scopedBinding(mode, root, commit, run)
    } else {
      check(mode === 'capture' && !extra.length && process.getuid() === 0 && /^[0-9a-f]{40}$/.test(commit), 'invalid privileged capture')
      const config = JSON.parse(configuration)
      check([root, config.unitDir, config.envFile, config.sqlitePath].every(value => typeof value === 'string' && path.isAbsolute(value) && !/[\s%"\\]/.test(value)), 'invalid capture path')
      const property = name => run('systemctl', ['show', 'trada-folio.service', `--property=${name}`, '--value'])
      const unitContents = regular(path.join(config.unitDir, 'trada-folio.service'), 0)
      console.log(JSON.stringify(captureFolioFence(root, commit, config, unitContents, property, { readSourceIdentity: (primaryBackupInitialized) => configuredSourceIdentity(root, config.envFile, run, primaryBackupInitialized) })))
    }
  } catch (error) {
    console.error(process.argv[2] === 'capture' ? 'Folio privileged runtime fence verification failed'
      : error.message.startsWith('Folio runtime fence:') ? error.message : 'Folio privileged runtime fence operation failed')
    process.exitCode = 1
  }
}
