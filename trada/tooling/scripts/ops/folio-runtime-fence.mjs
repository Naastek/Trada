import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { readJournal, assertStart } from './folio-read-model-cutover.mjs'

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
  const backupManifest = path.join(deployRoot, 'backups', path.basename(root) + '-quiesced', 'backup-manifest.json')
  check(journal.backupDigest === hash(readFileSync(backupManifest)), 'backup binding drift')
  assertStart(journalFile, { mode, releasePath: root, commit, sqlitePath: config.sqlitePath, sourceIdentity: journal.sourceIdentity })
  for (const line of ['User=ubuntu', 'Group=ubuntu', 'UMask=0077', 'Environment=NODE_ENV=production', 'Environment=HOST=127.0.0.1', 'Environment=PORT=8797', 'Environment=PLATFORM_AUTH_MODE=required', 'Environment=PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176', 'Environment=PLATFORM_SESSION_COOKIE_NAME=passauth_session', 'NoNewPrivileges=true', 'PrivateTmp=true', 'ProtectSystem=full', `WorkingDirectory=${root}`, 'ExecStart=/usr/bin/npm --workspace ./backend/apps/folio run start']) directive(unitContents, line)
  check(property('ExecStart').includes('/usr/bin/npm') && property('ExecStart').includes('--workspace ./backend/apps/folio run start'), 'loaded executable drift')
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
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [mode, root, commit, configuration, ...extra] = process.argv.slice(2)
    check(mode === 'capture' && !extra.length && process.getuid() === 0 && /^[0-9a-f]{40}$/.test(commit), 'invalid privileged capture')
    const config = JSON.parse(configuration)
    check([root, config.unitDir, config.envFile, config.sqlitePath].every(value => typeof value === 'string' && path.isAbsolute(value) && !/[\s%"\\]/.test(value)), 'invalid capture path')
    const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 10000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    const property = name => run('systemctl', ['show', 'trada-folio.service', `--property=${name}`, '--value'])
    const unitContents = regular(path.join(config.unitDir, 'trada-folio.service'), 0)
    console.log(JSON.stringify(captureFolioFence(root, commit, config, unitContents, property, { readSourceIdentity: (primaryBackupInitialized) => configuredSourceIdentity(root, config.envFile, run, primaryBackupInitialized) })))
  } catch { console.error('Folio privileged runtime fence verification failed'); process.exitCode = 1 }
}
