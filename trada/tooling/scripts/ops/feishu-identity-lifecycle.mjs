import { randomUUID } from 'node:crypto'
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, realpathSync, rmdirSync, unlinkSync, writeSync,
} from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const LOCK_NAME = '.feishu-identity-lifecycle.lock'
const OWNER_NAME = 'owner.json'

function sameEntry(left, right) {
  return left.dev === right.dev && left.ino === right.ino
}

function directoryWithoutSymlink(directory) {
  const absolute = path.resolve(directory)
  let current = path.parse(absolute).root
  for (const part of absolute.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    const info = lstatSync(current)
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error('Feishu identity lifecycle lock parent must contain only real directories')
    }
  }
  return lstatSync(absolute)
}

/**
 * Interprocess claim shared by first bootstrap and account erasure. An existing
 * entry is never inspected as an invitation to recover or remove it: even a
 * crashed owner requires a separate, reviewed recovery procedure.
 */
export function acquireFeishuIdentityLifecycleLock(passauthSqlitePath) {
  if (typeof passauthSqlitePath !== 'string' || !passauthSqlitePath) {
    throw new Error('PassAuth SQLite path is required for the Feishu identity lifecycle lock')
  }
  // Canonicalize aliases such as macOS /var -> /private/var so every process
  // contends for the same directory, then reject symlinks in that real path.
  const parent = realpathSync(path.dirname(path.resolve(passauthSqlitePath)))
  const parentInfo = directoryWithoutSymlink(parent)
  const uid = process.getuid?.()
  if ((uid !== undefined && uid !== 0 && parentInfo.uid !== uid && parentInfo.uid !== 0) || (parentInfo.mode & 0o022) !== 0) {
    throw new Error('Feishu identity lifecycle lock parent has an unsafe owner or group/world-writable permissions')
  }
  const lockPath = path.join(parent, LOCK_NAME)
  try {
    mkdirSync(lockPath, { mode: 0o700 })
  } catch (error) {
    if (error?.code === 'EEXIST') {
      throw new Error('Feishu identity lifecycle lock already exists; another operation or stale lock requires review', { cause: error })
    }
    throw error
  }

  // After mkdir succeeds, any setup failure leaves a stale lock deliberately.
  // No later caller may assume an incomplete owner record means it can take over.
  const ownerPath = path.join(lockPath, OWNER_NAME)
  const nonce = randomUUID()
  let lockInfo
  let ownerInfo
  let lockFd
  try {
    lockFd = openSync(lockPath, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    lockInfo = fstatSync(lockFd)
    const visibleLock = lstatSync(lockPath)
    if (!lockInfo.isDirectory() || !sameEntry(lockInfo, visibleLock) || (uid !== undefined && lockInfo.uid !== uid)) {
      throw new Error('Feishu identity lifecycle lock directory changed during claim')
    }
    const ownerFd = openSync(ownerPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    try {
      const payload = Buffer.from(`${JSON.stringify({ schemaVersion: 1, nonce, pid: process.pid, uid, createdAt: new Date().toISOString() })}\n`)
      let offset = 0
      while (offset < payload.length) offset += writeSync(ownerFd, payload, offset, payload.length - offset)
      fsyncSync(ownerFd)
      ownerInfo = fstatSync(ownerFd)
    } finally {
      closeSync(ownerFd)
    }
    if (!sameEntry(ownerInfo, lstatSync(ownerPath))) throw new Error('Feishu identity lifecycle owner record changed during claim')
    fsyncSync(lockFd)
    const parentFd = openSync(parent, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    try { fsyncSync(parentFd) } finally { closeSync(parentFd) }
  } finally {
    if (lockFd !== undefined) closeSync(lockFd)
  }

  let released = false
  return {
    lockPath,
    release() {
      if (released) return
      let currentLock
      let currentOwner
      try {
        currentLock = lstatSync(lockPath)
        currentOwner = lstatSync(ownerPath)
      } catch {
        throw new Error('Feishu identity lifecycle lock changed before release; preserve it for review')
      }
      if (!currentLock.isDirectory() || !sameEntry(currentLock, lockInfo) ||
          !currentOwner.isFile() || currentOwner.nlink !== 1 || !sameEntry(currentOwner, ownerInfo)) {
        throw new Error('Feishu identity lifecycle lock has a foreign replacement; preserve it for review')
      }
      let contents
      try { contents = JSON.parse(readFileSync(ownerPath, 'utf8')) } catch {
        throw new Error('Feishu identity lifecycle owner record changed; preserve it for review')
      }
      if (contents.nonce !== nonce) throw new Error('Feishu identity lifecycle owner record changed; preserve it for review')
      // Only our own regular file and then an empty directory may be removed.
      // A foreign child makes rmdir fail and leaves the directory for review.
      unlinkSync(ownerPath)
      rmdirSync(lockPath)
      released = true
    },
  }
}

function runHolderCli(args) {
  if (args.length !== 3 || args[0] !== 'hold' || args[1] !== '--passauth-sqlite' ||
      !path.isAbsolute(args[2]) || path.normalize(args[2]) !== args[2]) {
    throw new Error('Usage: feishu-identity-lifecycle.mjs hold --passauth-sqlite <normalized-absolute-path>')
  }
  const lock = acquireFeishuIdentityLifecycleLock(args[2])
  let input = ''
  let finished = false
  function fail(message) {
    if (finished) return
    finished = true
    process.stderr.write(`Feishu identity lifecycle holder: ${message}\n`)
    // An invalid command, broken pipe or premature EOF must leave a stale
    // lock. The caller must not silently resume a potentially partial backup.
    process.exit(1)
  }
  process.once('SIGTERM', () => process.exit(143))
  process.once('SIGINT', () => process.exit(130))
  process.once('SIGHUP', () => process.exit(129))
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    if (finished) return
    input += chunk
    if (!'release\n'.startsWith(input)) return fail('invalid release command; lock preserved')
    if (input !== 'release\n') return
    finished = true
    try {
      lock.release()
      process.stdout.write('released\n', () => process.exit(0))
    } catch (error) {
      process.stderr.write(`Feishu identity lifecycle holder: ${error instanceof Error ? error.message : String(error)}\n`)
      process.exit(1)
    }
  })
  process.stdin.once('end', () => fail('stdin closed without release; lock preserved'))
  process.stdin.once('error', () => fail('stdin failed without release; lock preserved'))
  process.stdout.write('ready\n')
  process.stdin.resume()
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { runHolderCli(process.argv.slice(2)) } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  }
}
