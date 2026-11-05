import { constants as fsConstants } from 'node:fs'
import { spawn } from 'node:child_process'
import { open, readdir } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import path from 'node:path'

import { ownershipMarkerFileName, transactionRootRelativePath } from './scaffold-trada-journal.mjs'
import { directoryFdMutationPython } from './scaffold-trada-verify.mjs'
import { isRecord, json } from './scaffold-trada-input.mjs'
import { assertNoSymlink, authenticateOwnershipMarker, callBoundary, ensureDirectory, identitiesEqual, optionalLstat, ownershipAuthentication, readNoFollow, serializedIdentity, writeDurableNewFile } from './scaffold-trada-fs.mjs'
import { closeDirectoryFdMutation, finishDirectoryFdMutation, prepareDirectoryFdMutation } from './scaffold-trada-fs-transaction.mjs'

const lockRelativePath = '.codex-local/scaffold.lock'

const lockOwnerRelativePath = '.codex-local/scaffold.lock.owner.json'

const lockOwnerRecordsRelativePath = '.codex-local/scaffold-owner-records'

const ownerGenerationPattern = /^owner\.(\d{6})\.json$/

const advisoryLockProgram = String.raw`
import fcntl
import os
import stat
import sys
import tempfile

if sys.argv[1:] == ["probe"]:
    with tempfile.TemporaryFile(prefix="trada-flock-probe-") as handle:
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    sys.exit(0)

expected_dev, expected_ino = sys.argv[1:]
value = os.fstat(3)
if not stat.S_ISREG(value.st_mode) or str(value.st_dev) != expected_dev or str(value.st_ino) != expected_ino:
    raise RuntimeError("advisory lock descriptor identity changed")
fcntl.flock(3, fcntl.LOCK_EX | fcntl.LOCK_NB)
`

function validateLegacyOwnerRecord(source) {
  const owner = JSON.parse(source)
  if (
    !isRecord(owner) ||
    owner.schemaVersion !== 1 ||
    !Number.isInteger(owner.pid) ||
    owner.pid < 1 ||
    typeof owner.createdAt !== 'string' ||
    !Array.isArray(owner.ownershipTokens) ||
    owner.ownershipTokens.some((token) => typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token))
  ) {
    throw new Error('Scaffold legacy lock owner record is invalid')
  }
  return owner
}

function validateOwnerGeneration(source, expectedGeneration, expectedPreviousDigest) {
  const owner = JSON.parse(source)
  if (
    !isRecord(owner) ||
    owner.schemaVersion !== 2 ||
    owner.generation !== expectedGeneration ||
    !Number.isInteger(owner.pid) ||
    owner.pid < 1 ||
    typeof owner.createdAt !== 'string' ||
    owner.previousDigest !== expectedPreviousDigest ||
    !Array.isArray(owner.ownershipTokens) ||
    owner.ownershipTokens.some((token) => typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token)) ||
    source !== json(owner)
  ) {
    throw new Error(`Scaffold lock owner generation ${expectedGeneration} is invalid`)
  }
  return owner
}

async function readOwnerRecordHistory(root) {
  const legacyPath = path.join(root, lockOwnerRelativePath)
  const legacyStat = await optionalLstat(legacyPath)
  let legacy
  if (legacyStat) {
    if (legacyStat.isSymbolicLink() || !legacyStat.isFile()) {
      throw new Error('Scaffold legacy lock owner record is not a regular file')
    }
    const file = await readNoFollow(legacyPath)
    legacy = { ...file, record: validateLegacyOwnerRecord(file.source) }
  }

  const recordsPath = path.join(root, lockOwnerRecordsRelativePath)
  const recordsStat = await optionalLstat(recordsPath)
  if (!recordsStat) {
    return {
      generation: -1,
      latestSource: legacy?.source,
      ownershipTokens: [...new Set(legacy?.record.ownershipTokens ?? [])],
      previousDigest: legacy?.digest ?? null,
    }
  }
  if (recordsStat.isSymbolicLink() || !recordsStat.isDirectory()) {
    throw new Error('Scaffold lock owner history is not a real directory')
  }
  const entries = await readdir(recordsPath, { withFileTypes: true })
  const generations = []
  for (const entry of entries) {
    const match = ownerGenerationPattern.exec(entry.name)
    if (!entry.isFile() || !match) {
      throw new Error(`Scaffold lock owner history contains an unsupported entry: ${entry.name}`)
    }
    generations.push({ name: entry.name, generation: Number(match[1]) })
  }
  generations.sort((left, right) => left.generation - right.generation)

  let previousDigest = legacy?.digest ?? null
  let latestSource = legacy?.source
  let ownershipTokens = [...new Set(legacy?.record.ownershipTokens ?? [])]
  for (let index = 0; index < generations.length; index += 1) {
    const generation = generations[index]
    if (generation.generation !== index) {
      throw new Error('Scaffold lock owner generations are not contiguous')
    }
    const file = await readNoFollow(path.join(recordsPath, generation.name))
    const record = validateOwnerGeneration(file.source, index, previousDigest)
    previousDigest = file.digest
    latestSource = file.source
    ownershipTokens = [...new Set(record.ownershipTokens)]
  }
  return {
    generation: generations.length - 1,
    latestSource,
    ownershipTokens,
    previousDigest,
  }
}

async function appendOwnerRecord(root, ownershipTokens, expectedHistory, hooks) {
  const current = await readOwnerRecordHistory(root)
  if (
    current.generation !== expectedHistory.generation ||
    current.latestSource !== expectedHistory.latestSource ||
    current.previousDigest !== expectedHistory.previousDigest
  ) {
    throw new Error('Scaffold lock owner history changed before append')
  }
  const generation = current.generation + 1
  if (generation > 999_999) throw new Error('Scaffold lock owner history exhausted its generation range')
  const record = {
    schemaVersion: 2,
    generation,
    pid: process.pid,
    ownershipTokens: [...new Set(ownershipTokens)],
    createdAt: new Date().toISOString(),
    previousDigest: current.previousDigest,
  }
  const source = json(record)
  const stagingRelativePath = `.codex-local/scaffold-owner-staging/owner-${generation}-${randomBytes(6).toString('hex')}.json`
  const publishRelativePath = `.codex-local/scaffold-publish-staging/owner-${generation}-${randomBytes(6).toString('hex')}.json`
  await writeDurableNewFile(root, stagingRelativePath, source)
  await writeDurableNewFile(root, publishRelativePath, source)
  await ensureDirectory(root, lockOwnerRecordsRelativePath)
  const destinationRelativePath = `${lockOwnerRecordsRelativePath}/owner.${String(generation).padStart(6, '0')}.json`
  const mutation = await prepareDirectoryFdMutation({
    root,
    sourceRelativePath: publishRelativePath,
    destinationRelativePath,
  })
  let delegated = false
  try {
    await callBoundary(hooks, 'owner:after-next-durable-before-commit', { root, generation, stagingRelativePath })
    delegated = true
    await finishDirectoryFdMutation(mutation, 'rename')
  } catch (error) {
    throw new Error('Scaffold lock owner append lost an identity-bound race; all records were preserved', { cause: error })
  } finally {
    if (!delegated) await closeDirectoryFdMutation(mutation).catch(() => undefined)
  }
  const committed = await readOwnerRecordHistory(root)
  if (committed.generation !== generation || committed.latestSource !== source) {
    throw new Error('Scaffold lock owner append could not be verified')
  }
  return committed
}

async function pendingTransactionNames(root) {
  try {
    return await readdir(path.join(root, transactionRootRelativePath))
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return []
    throw error
  }
}

async function acquireScaffoldLock(root, hooks) {
  await ensureDirectory(root, '.codex-local')
  const lockPath = path.join(root, lockRelativePath)
  if (!(await optionalLstat(lockPath))) {
    try {
      await writeDurableNewFile(root, lockRelativePath, '')
    } catch (error) {
      if (!error || typeof error !== 'object' || error.code !== 'EEXIST') throw error
    }
  }
  await assertNoSymlink(root, lockRelativePath)
  const lockHandle = await open(lockPath, fsConstants.O_RDWR | fsConstants.O_NOFOLLOW)
  const expectedLock = serializedIdentity(await lockHandle.stat())
  let stderr = ''
  try {
    const status = await new Promise((resolve, reject) => {
      const child = spawn(directoryFdMutationPython, [
        '-c',
        advisoryLockProgram,
        expectedLock.dev,
        expectedLock.ino,
      ], {
        stdio: ['ignore', 'ignore', 'pipe', lockHandle.fd],
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk) => { stderr += chunk })
      child.once('error', reject)
      child.once('close', (exitStatus, signal) => resolve({ exitStatus, signal }))
    })
    if (status.exitStatus !== 0) {
      throw new Error(
        `Scaffold lock descriptor acquisition failed (status=${status.exitStatus}, signal=${status.signal ?? 'none'}${stderr.trim() ? `, stderr=${stderr.trim()}` : ''})`,
      )
    }
  } catch (error) {
    await lockHandle.close()
    throw new Error('Another scaffold operation owns the atomic advisory repository lock', { cause: error })
  }

  try {
    const currentLock = await readNoFollow(lockPath)
    if (!identitiesEqual(currentLock.identity, expectedLock)) {
      throw new Error('Scaffold atomic advisory lock file identity changed during acquisition')
    }
    const priorHistory = await readOwnerRecordHistory(root)
    const uniqueOwnershipTokens = await ownershipTokensReferencedByPendingTransactions(
      root,
      await pendingTransactionNames(root),
      priorHistory.ownershipTokens,
    )
    const ownerHistory = await appendOwnerRecord(root, uniqueOwnershipTokens, priorHistory, hooks)
    const finalLock = await readNoFollow(lockPath)
    if (!identitiesEqual(finalLock.identity, expectedLock)) {
      throw new Error('Scaffold atomic advisory lock file identity changed while recording ownership')
    }
    return {
      token: randomBytes(16).toString('hex'),
      tokenActivated: false,
      ownerHistory,
      ownershipTokens: uniqueOwnershipTokens,
      lockHandle,
      lockIdentity: expectedLock,
      hooks,
    }
  } catch (error) {
    await lockHandle.close()
    throw error
  }
}

async function activateScaffoldLockToken(root, lock) {
  if (lock.tokenActivated) return
  const currentOwner = await readOwnerRecordHistory(root)
  if (
    currentOwner.generation !== lock.ownerHistory.generation ||
    currentOwner.latestSource !== lock.ownerHistory.latestSource
  ) {
    throw new Error('Scaffold lock owner record changed before transaction token activation')
  }
  lock.ownershipTokens = [...new Set([...lock.ownershipTokens, lock.token])]
  lock.ownerHistory = await appendOwnerRecord(root, lock.ownershipTokens, currentOwner, lock.hooks)
  lock.tokenActivated = true
}

async function ownershipTokensReferencedByPendingTransactions(root, pendingTransactions, ownershipTokens) {
  const referenced = new Set()
  for (const entryName of pendingTransactions) {
    const transactionPath = path.join(root, transactionRootRelativePath, entryName)
    const entryStat = await optionalLstat(transactionPath)
    if (!entryStat?.isDirectory() || entryStat.isSymbolicLink()) return ownershipTokens
    const operationId = entryName.startsWith('.creating-')
      ? entryName.slice('.creating-'.length)
      : entryName.startsWith('.completed-')
        ? entryName.slice('.completed-'.length)
        : entryName.startsWith('.rolled-back-')
          ? entryName.slice('.rolled-back-'.length)
        : entryName
    try {
      const marker = authenticateOwnershipMarker(
        (await readNoFollow(path.join(transactionPath, ownershipMarkerFileName))).source,
        operationId,
        ownershipTokens,
      )
      for (const token of ownershipTokens) {
        if (ownershipAuthentication(token, operationId, marker.nonce) === marker.authentication) referenced.add(token)
      }
    } catch {
      return ownershipTokens
    }
  }
  return [...referenced]
}

async function releaseScaffoldLock(root, lock) {
  let releaseError
  try {
    const heldLock = serializedIdentity(await lock.lockHandle.stat())
    if (!identitiesEqual(heldLock, lock.lockIdentity)) throw new Error('Scaffold advisory lock descriptor identity changed')
    const currentLock = await readNoFollow(path.join(root, lockRelativePath))
    if (!identitiesEqual(currentLock.identity, lock.lockIdentity)) {
      throw new Error('Scaffold atomic advisory lock file identity changed; refusing owner-record cleanup')
    }
    const currentOwner = await readOwnerRecordHistory(root)
    if (
      currentOwner.generation !== lock.ownerHistory.generation ||
      currentOwner.latestSource !== lock.ownerHistory.latestSource
    ) {
      throw new Error('Scaffold lock owner record changed; refusing to append final state')
    }
    const referencedTokens = await ownershipTokensReferencedByPendingTransactions(
      root,
      await pendingTransactionNames(root),
      lock.ownershipTokens,
    )
    if (JSON.stringify(referencedTokens) !== JSON.stringify(lock.ownershipTokens)) {
      lock.ownerHistory = await appendOwnerRecord(root, referencedTokens, currentOwner, lock.hooks)
      lock.ownershipTokens = referencedTokens
    }
  } catch (error) {
    releaseError = error
  } finally {
    try {
      await lock.lockHandle.close()
    } catch (error) {
      if (!releaseError) releaseError = error
    }
  }
  if (releaseError) throw releaseError
}

export { acquireScaffoldLock, activateScaffoldLockToken, advisoryLockProgram, releaseScaffoldLock }
