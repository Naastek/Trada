import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { execFileSync } from 'node:child_process'
import {
  chmodSync, closeSync, constants, copyFileSync, existsSync, fstatSync, fsyncSync,
  lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'

export const LINUX_PATHS = Object.freeze({
  deploy: '/opt/trada/.trada-deploy',
  current: '/opt/trada/.trada-deploy/current',
  backupLock: '/run/lock/shared-project-backup.lock',
  installedBackupTool: '/usr/local/sbin/shared-project-daily-backup',
  pendingRoot: '/opt/trada/.trada-deploy/feishu-unification',
  backups: '/var/backups/trada/feishu-unification',
  db: Object.freeze({
    passauth: '/var/lib/passauth/passauth.sqlite',
    seal: '/var/lib/seal/seal.sqlite',
    expenses: '/var/lib/expenses/expenses.sqlite',
    identity: '/var/lib/passauth/feishu-identity.sqlite',
  }),
  env: Object.freeze({
    passauth: '/etc/passauth/passauth.env',
    seal: '/etc/seal/auth-bridge.env',
    expenses: '/etc/expenses/expenses.env',
  }),
  ingress: '/var/lib/passauth/feishu-ingress.json',
})

const SAFE_ID = /^[a-z0-9][a-z0-9-]{5,95}$/

export function assertPrivateRegularFile(filename, { uid = 0, mode = 0o600 } = {}) {
  if (!path.isAbsolute(filename) || path.normalize(filename) !== filename) throw new Error('unsafe absolute file path')
  let cursor = path.dirname(filename)
  while (cursor !== '/') {
    const st = lstatSync(cursor)
    if (!st.isDirectory() || st.isSymbolicLink() || st.mode & 0o022) throw new Error('unsafe file ancestor')
    cursor = path.dirname(cursor)
  }
  const st = lstatSync(filename)
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.uid !== uid || (st.mode & 0o7777) !== mode) {
    throw new Error('private file owner, mode or type mismatch')
  }
  return st
}

export function sha256File(filename) {
  return createHash('sha256').update(readFileSync(filename)).digest('hex')
}

function syncDirectory(directory) {
  const fd = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY)
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

export function writePrivateJsonExclusive(filename, value) {
  const directory = path.dirname(filename)
  const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`)
  const fd = openSync(filename, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)
  try { writeFileSync(fd, bytes); fsyncSync(fd) } finally { closeSync(fd) }
  syncDirectory(directory)
  return sha256File(filename)
}

export function replacePrivateJson(filename, value, { uid = 0 } = {}) {
  assertPrivateRegularFile(filename, { uid })
  const directory = path.dirname(filename)
  const temp = path.join(directory, `.${path.basename(filename)}.${randomUUID()}.tmp`)
  writePrivateJsonExclusive(temp, value)
  renameSync(temp, filename)
  syncDirectory(directory)
  return sha256File(filename)
}

export function createPrivateOperation(paths = LINUX_PATHS, id = randomUUID(), { uid = 0 } = {}) {
  if (!SAFE_ID.test(id)) throw new Error('unsafe operation id')
  const parent = paths.pendingRoot
  if (!existsSync(parent)) mkdirSync(parent, { mode: 0o700 })
  const parentStat = lstatSync(parent)
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink() || parentStat.uid !== uid || (parentStat.mode & 0o7777) !== 0o700) {
    throw new Error('unsafe operation root')
  }
  const directory = path.join(parent, id)
  mkdirSync(directory, { mode: 0o700 })
  syncDirectory(parent)
  return { id, directory, pending: path.join(directory, 'pending.json') }
}

export function snapshotConfig(source, destination) {
  const before = lstatSync(source)
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1) throw new Error('unsafe config source')
  copyFileSync(source, destination, constants.COPYFILE_EXCL)
  chmodSync(destination, 0o600)
  const after = lstatSync(source)
  if (before.ino !== after.ino || before.dev !== after.dev || before.size !== after.size || before.mtimeMs !== after.mtimeMs ||
      sha256File(source) !== sha256File(destination)) throw new Error('config changed during snapshot')
  const fd = openSync(destination, constants.O_RDONLY | constants.O_NOFOLLOW)
  try { fsyncSync(fd) } finally { closeSync(fd) }
  syncDirectory(path.dirname(destination))
  return { path: destination, sha256: sha256File(destination), uid: before.uid, gid: before.gid, mode: before.mode & 0o777 }
}

export function assertLockEntity(st, opened, { ownerUid, ownerGid, fileMode }) {
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.uid !== ownerUid ||
      (ownerGid !== undefined && st.gid !== ownerGid) ||
      (fileMode !== undefined && (st.mode & 0o7777) !== fileMode) ||
      !opened.isFile() || opened.nlink !== 1 || opened.dev !== st.dev || opened.ino !== st.ino ||
      opened.uid !== st.uid || opened.gid !== st.gid || opened.mode !== st.mode) {
    throw new Error('unsafe flock file or replaced inode')
  }
}

/** Keeps flock alive on a dedicated child until release. Never interprets a caller path in shell. */
export async function acquireFlock(filename, { spawnProcess = spawn, timeoutMs = 5000,
  ownerUid = 0, ownerGid, fileMode } = {}) {
  // The host's existing deploy lock belongs to ubuntu. Never manufacture a new inode.
  const fd = openSync(filename, constants.O_RDWR | constants.O_NOFOLLOW)
  let child
  try {
    const st = lstatSync(filename)
    const opened = fstatSync(fd)
    assertLockEntity(st, opened, { ownerUid, ownerGid, fileMode })
    // util-linux flock's inherited-FD form accepts only an FD number. The
    // static shell keeps that same open file description after flock exits.
    child = spawnProcess('/bin/sh', ['-c', '/usr/bin/flock -n 3 || exit 75; printf "ready\\n"; cat >/dev/null'],
      { stdio: ['pipe', 'pipe', 'pipe', fd] })
  } finally { closeSync(fd) }
  let ready = false
  try {
    await new Promise((resolve, reject) => {
      let output = ''
      const timer = setTimeout(() => reject(new Error('flock ready timeout')), timeoutMs)
      child.once('error', reject)
      child.once('exit', () => reject(new Error('flock unavailable')))
      child.stdout.on('data', (chunk) => {
        output += chunk.toString('utf8')
        if (output === 'ready\n') { ready = true; clearTimeout(timer); resolve() }
        if (output.length > 16) reject(new Error('invalid flock handshake'))
      })
    })
    return { owned: true, child, release: async () => {
      if (child.exitCode !== null) throw new Error('flock holder exited before release')
      const closed = new Promise((resolve, reject) => {
        child.once('close', (code) => code === 0 ? resolve() : reject(new Error('flock holder failed')))
        child.once('error', reject)
      })
      child.stdin.end()
      await closed
    } }
  } catch (error) {
    if (!ready) child.kill('SIGTERM')
    throw error
  }
}

function verifyHostToolsAndLockPath(paths) {
  const releaseRoot = realpathSync(paths.current)
  const coverageFile = path.join(releaseRoot, 'trada/tooling/scripts/ops/release-coverage.json')
  const coverage = JSON.parse(readFileSync(coverageFile, 'utf8'))
  const requiredTools = [
    '/usr/local/sbin/shared-project-daily-backup',
    '/usr/local/sbin/shared-backup-retention',
    '/usr/local/libexec/shared-maintenance/verify-backup-manifest.mjs',
  ]
  if (coverage?.schemaVersion !== 2 || Object.keys(coverage.installedTools ?? {}).sort().join(',') !== requiredTools.sort().join(',')) {
    throw new Error('release coverage does not pin the three installed host tools')
  }
  for (const filename of requiredTools) {
    const stat = lstatSync(filename)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== 0 || (stat.mode & 0o022) !== 0 ||
        sha256File(filename) !== coverage.installedTools[filename]) {
      throw new Error('installed host tool differs from this release coverage')
    }
  }
  const installed = readFileSync(paths.installedBackupTool, 'utf8')
  if (!installed.includes(`lock_file=${paths.backupLock}`)) throw new Error('installed backup tool lock path differs')
}

export async function acquireOrderedFlocks(paths = LINUX_PATHS, options = {}) {
  if (process.getuid?.() !== 0) throw new Error('production locks require root controller')
  verifyHostToolsAndLockPath(paths)
  const uid = Number(execFileSync('/usr/bin/id', ['-u', 'ubuntu'], { encoding: 'utf8', timeout: 3000 }).trim())
  const gid = Number(execFileSync('/usr/bin/id', ['-g', 'ubuntu'], { encoding: 'utf8', timeout: 3000 }).trim())
  if (!Number.isSafeInteger(uid) || uid <= 0 || !Number.isSafeInteger(gid) || gid <= 0) {
    throw new Error('ubuntu deploy lock identity is invalid')
  }
  const backup = await acquireFlock(paths.backupLock, { spawnProcess: options.spawnProcess,
    ownerUid: 0, fileMode: 0o600 })
  try {
    const deploy = await acquireFlock(path.join(paths.deploy, 'deploy.lock'), { spawnProcess: options.spawnProcess,
      ownerUid: uid, ownerGid: gid, fileMode: 0o664 })
    try { verifyHostToolsAndLockPath(paths) }
    catch (error) { await deploy.release(); throw error }
    return { owned: true, order: 'backup-deploy', backup, deploy }
  } catch (error) {
    await backup.release()
    throw error
  }
}

export async function releaseOrderedFlocks(locks) {
  try { await locks.deploy.release() }
  finally { await locks.backup.release() }
}
