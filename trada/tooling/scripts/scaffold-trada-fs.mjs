import { constants as fsConstants } from 'node:fs'
import { spawn } from 'node:child_process'
import { lstat, open, realpath, stat } from 'node:fs/promises'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import path from 'node:path'

import { directoryFdMutationPython } from './scaffold-trada-verify.mjs'
import { directoryFdMkdirProgram, directoryFdWriteProgram } from './scaffold-trada-fs-transaction.mjs'
import { isRecord, json } from './scaffold-trada-input.mjs'

async function optionalLstat(target) {
  try {
    return await lstat(target)
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return undefined
    throw error
  }
}

async function assertNoSymlink(root, relativePath) {
  const segments = relativePath.split('/').filter(Boolean)
  let current = root
  const rootStat = await lstat(root)
  if (rootStat.isSymbolicLink()) {
    throw new Error(`Scaffold root may not be a symbolic link: ${root}`)
  }
  for (const segment of segments) {
    current = path.join(current, segment)
    const stat = await optionalLstat(current)
    if (!stat) return
    if (stat.isSymbolicLink()) {
      throw new Error(`Scaffold refuses symbolic link path: ${path.relative(root, current)}`)
    }
  }
}

function assertInsideRoot(root, target) {
  const relative = path.relative(root, target)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Scaffold target escapes root: ${target}`)
  }
}

function sha256(source) {
  return createHash('sha256').update(source).digest('hex')
}

function ownershipAuthentication(token, operationId, nonce) {
  return createHmac('sha256', token)
    .update(`${operationId}\n${nonce}\ntrada-app-scaffold-v1`)
    .digest('hex')
}

function createOwnershipMarker(operationId, token) {
  const nonce = randomBytes(16).toString('hex')
  return json({
    schemaVersion: 1,
    operationId,
    nonce,
    authentication: ownershipAuthentication(token, operationId, nonce),
  })
}

function authenticateOwnershipMarker(source, operationId, ownershipTokens) {
  let marker
  try {
    marker = JSON.parse(source)
  } catch {
    throw new Error(`Scaffold creating transaction has an invalid ownership marker: ${operationId}`)
  }
  if (
    !isRecord(marker) ||
    marker.schemaVersion !== 1 ||
    marker.operationId !== operationId ||
    typeof marker.nonce !== 'string' ||
    !/^[a-f0-9]{32}$/.test(marker.nonce) ||
    typeof marker.authentication !== 'string' ||
    !/^[a-f0-9]{64}$/.test(marker.authentication)
  ) {
    throw new Error(`Scaffold creating transaction ownership marker is malformed: ${operationId}`)
  }
  const authenticated = ownershipTokens.some(
    (token) => ownershipAuthentication(token, operationId, marker.nonce) === marker.authentication,
  )
  if (!authenticated) {
    throw new Error(`Scaffold creating transaction ownership marker is not authenticated: ${operationId}`)
  }
  return marker
}

function serializedIdentity(fileStat) {
  return {
    dev: String(fileStat.dev),
    ino: String(fileStat.ino),
  }
}

function identitiesEqual(left, right) {
  return left?.dev === right?.dev && left?.ino === right?.ino
}

async function directoryIdentity(root, relativePath = '') {
  const absolute = path.resolve(root, relativePath)
  assertInsideRoot(root, absolute)
  await assertNoSymlink(root, relativePath)
  const [resolved, fileStat] = await Promise.all([realpath(absolute), stat(absolute)])
  if (resolved !== absolute || !fileStat.isDirectory()) {
    throw new Error(`Scaffold directory must be a real directory inside root: ${relativePath || '.'}`)
  }
  return serializedIdentity(fileStat)
}

async function assertStableDirectory(root, relativePath, expectedIdentity) {
  const current = await directoryIdentity(root, relativePath)
  if (expectedIdentity && !identitiesEqual(current, expectedIdentity)) {
    throw new Error(`Scaffold directory identity changed during the operation: ${relativePath || '.'}`)
  }
  return current
}

async function readNoFollow(file) {
  const handle = await open(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
  try {
    const [source, fileStat] = await Promise.all([handle.readFile('utf8'), handle.stat()])
    if (!fileStat.isFile()) throw new Error(`Expected a regular file: ${file}`)
    return { source, identity: serializedIdentity(fileStat), digest: sha256(source) }
  } finally {
    await handle.close()
  }
}

async function createDirectoryExclusive(root, parentRelative, name, mode, parentIdentity) {
  if (!directoryFdMutationPython) {
    throw new Error('Atomic directory-fd mkdir runtime was not preflighted; refusing --write mutation')
  }
  const parent = await openBoundDirectory(root, parentRelative, parentIdentity)
  const relativePath = parentRelative ? `${parentRelative}/${name}` : name
  await assertNoSymlink(root, relativePath)
  let stderr = ''
  try {
    const result = await new Promise((resolve, reject) => {
      const child = spawn(directoryFdMutationPython, [
        '-c',
        directoryFdMkdirProgram,
        name,
        parent.identity.dev,
        parent.identity.ino,
        mode.toString(8),
      ], {
        stdio: ['ignore', 'ignore', 'pipe', parent.handle.fd],
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk) => { stderr += chunk })
      child.once('error', reject)
      child.once('close', (status, signal) => resolve({ status, signal }))
    })
    if (result.status !== 0) {
      throw new Error(
        `Atomic directory-fd mkdir failed (status=${result.status}, signal=${result.signal ?? 'none'}${stderr.trim() ? `, stderr=${stderr.trim()}` : ''})`,
      )
    }
  } finally {
    await parent.handle.close()
  }
  await assertStableDirectory(root, parentRelative, parentIdentity)
  await assertNoSymlink(root, relativePath)
  const created = await lstat(path.join(root, relativePath))
  if (!created.isDirectory() || created.isSymbolicLink()) {
    throw new Error(`Atomic directory-fd mkdir could not be verified: ${relativePath}`)
  }
}

async function ensureDirectory(root, relativePath, mode = 0o700) {
  const segments = relativePath.split('/').filter(Boolean)
  let currentRelative = ''
  for (const segment of segments) {
    const parentRelative = currentRelative
    const parentIdentity = await directoryIdentity(root, parentRelative)
    currentRelative = currentRelative ? `${currentRelative}/${segment}` : segment
    const absolute = path.join(root, currentRelative)
    const existing = await optionalLstat(absolute)
    if (!existing) {
      await createDirectoryExclusive(root, parentRelative, segment, mode, parentIdentity)
    }
    await assertNoSymlink(root, currentRelative)
    const created = await lstat(absolute)
    if (!created.isDirectory()) throw new Error(`Scaffold path is not a directory: ${currentRelative}`)
  }
  return directoryIdentity(root, relativePath)
}

async function writeDurableNewFile(root, relativePath, source, mode = 0o600) {
  const parentRelative = path.posix.dirname(relativePath) === '.' ? '' : path.posix.dirname(relativePath)
  await ensureDirectory(root, parentRelative)
  const parentIdentity = await directoryIdentity(root, parentRelative)
  const parent = await openBoundDirectory(root, parentRelative, parentIdentity)
  if (!directoryFdMutationPython) {
    await parent.handle.close()
    throw new Error('Atomic directory-fd write runtime was not preflighted; refusing --write mutation')
  }
  await assertNoSymlink(root, relativePath)
  const sourceDigest = sha256(source)
  let stderr = ''
  try {
    const result = await new Promise((resolve, reject) => {
      const child = spawn(directoryFdMutationPython, [
        '-c',
        directoryFdWriteProgram,
        path.posix.basename(relativePath),
        parent.identity.dev,
        parent.identity.ino,
        mode.toString(8),
        sourceDigest,
      ], {
        stdio: ['pipe', 'ignore', 'pipe', parent.handle.fd],
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk) => { stderr += chunk })
      child.stdin.on('error', () => undefined)
      child.once('error', reject)
      child.once('close', (status, signal) => resolve({ status, signal }))
      child.stdin.end(source)
    })
    if (result.status !== 0) {
      throw new Error(
        `Atomic directory-fd write failed (status=${result.status}, signal=${result.signal ?? 'none'}${stderr.trim() ? `, stderr=${stderr.trim()}` : ''})`,
      )
    }
  } finally {
    await parent.handle.close()
  }
  await assertNoSymlink(root, relativePath)
  await assertStableDirectory(root, parentRelative, parentIdentity)
  const written = await readNoFollow(path.join(root, relativePath))
  if (written.digest !== sourceDigest) throw new Error(`Atomic directory-fd write could not be verified: ${relativePath}`)
}

function relativeParent(relativePath) {
  const parent = path.posix.dirname(relativePath)
  return parent === '.' ? '' : parent
}

async function openBoundDirectory(root, relativePath, expectedIdentity) {
  await assertNoSymlink(root, relativePath)
  const handle = await open(
    path.join(root, relativePath),
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW,
  )
  try {
    const value = await handle.stat()
    const identity = serializedIdentity(value)
    if (!value.isDirectory() || (expectedIdentity && !identitiesEqual(identity, expectedIdentity))) {
      throw new Error(`Scaffold bound directory identity changed: ${relativePath || '.'}`)
    }
    await assertStableDirectory(root, relativePath, identity)
    return { handle, identity, relativePath }
  } catch (error) {
    await handle.close()
    throw error
  }
}

async function callBoundary(hooks, name, context = {}) {
  await hooks?.onBoundary?.(name, context)
}

export { assertInsideRoot, assertNoSymlink, assertStableDirectory, authenticateOwnershipMarker, callBoundary, createDirectoryExclusive, createOwnershipMarker, directoryIdentity, ensureDirectory, identitiesEqual, openBoundDirectory, optionalLstat, ownershipAuthentication, readNoFollow, relativeParent, serializedIdentity, sha256, writeDurableNewFile }
