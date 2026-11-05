import { spawn } from 'node:child_process'
import { lstat } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import path from 'node:path'

import { directoryFdMutationPython } from './scaffold-trada-verify.mjs'
import { assertNoSymlink, assertStableDirectory, callBoundary, directoryIdentity, ensureDirectory, identitiesEqual, openBoundDirectory, optionalLstat, readNoFollow, relativeParent, serializedIdentity, writeDurableNewFile } from './scaffold-trada-fs.mjs'
import { updateJournal } from './scaffold-trada-journal.mjs'

const directoryFdMutationProgram = String.raw`
import ctypes
import errno
import hashlib
import os
import platform
import stat
import sys
import tempfile

def rename_no_replace(source_fd, source_name, destination_fd, destination_name):
    libc = ctypes.CDLL(None, use_errno=True)
    encoded_source = os.fsencode(source_name)
    encoded_destination = os.fsencode(destination_name)
    system = platform.system()
    if system == "Darwin" and hasattr(libc, "renameatx_np"):
        renameatx_np = libc.renameatx_np
        renameatx_np.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        renameatx_np.restype = ctypes.c_int
        result = renameatx_np(source_fd, encoded_source, destination_fd, encoded_destination, 0x00000004 | 0x00000010)
    elif system == "Linux" and hasattr(libc, "renameat2"):
        renameat2 = libc.renameat2
        renameat2.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        renameat2.restype = ctypes.c_int
        result = renameat2(source_fd, encoded_source, destination_fd, encoded_destination, 0x00000001)
    else:
        raise RuntimeError("no supported no-replace renameat primitive")
    if result != 0:
        error_number = ctypes.get_errno()
        raise OSError(error_number, os.strerror(error_number))

if sys.argv[1:] == ["probe"]:
    with tempfile.TemporaryDirectory(prefix="trada-dirfd-probe-") as probe_root:
        source_parent = os.path.join(probe_root, "source")
        destination_parent = os.path.join(probe_root, "destination")
        os.mkdir(source_parent)
        os.mkdir(destination_parent)
        with open(os.path.join(source_parent, "value"), "wb") as handle:
            handle.write(b"source")
            handle.flush()
            os.fsync(handle.fileno())
        with open(os.path.join(destination_parent, "value"), "wb") as handle:
            handle.write(b"destination")
        source_fd = os.open(source_parent, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        destination_fd = os.open(destination_parent, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        try:
            try:
                rename_no_replace(source_fd, "value", destination_fd, "value")
            except OSError as error:
                if error.errno != errno.EEXIST:
                    raise
            else:
                raise RuntimeError("no-replace rename overwrote an existing destination")
            os.unlink("value", dir_fd=destination_fd)
            rename_no_replace(source_fd, "value", destination_fd, "value")
            if open(os.path.join(destination_parent, "value"), "rb").read() != b"source":
                raise RuntimeError("no-replace rename probe produced unexpected content")
        finally:
            os.close(source_fd)
            os.close(destination_fd)
    sys.exit(0)

operation, source_kind, source_name, destination_name, source_dev, source_ino, source_digest, source_parent_dev, source_parent_ino, destination_parent_dev, destination_parent_ino = sys.argv[1:]

if os.path.basename(source_name) != source_name or os.path.basename(destination_name) != destination_name:
    raise RuntimeError("directory-fd mutation accepts basenames only")

def assert_parent(fd, expected_dev, expected_ino):
    value = os.fstat(fd)
    if not stat.S_ISDIR(value.st_mode) or str(value.st_dev) != expected_dev or str(value.st_ino) != expected_ino:
        raise RuntimeError("bound parent directory identity changed")

def snapshot(fd, name, expected_kind):
    if expected_kind == "directory":
        value = os.stat(name, dir_fd=fd, follow_symlinks=False)
        if not stat.S_ISDIR(value.st_mode):
            raise RuntimeError("bound source is not a directory")
        return str(value.st_dev), str(value.st_ino), "-"
    if expected_kind != "file":
        raise RuntimeError("unsupported bound source kind")
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    file_fd = os.open(name, flags, dir_fd=fd)
    try:
        value = os.fstat(file_fd)
        if not stat.S_ISREG(value.st_mode):
            raise RuntimeError("bound source is not a regular file")
        digest = hashlib.sha256()
        while True:
            chunk = os.read(file_fd, 1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
        return str(value.st_dev), str(value.st_ino), digest.hexdigest()
    finally:
        os.close(file_fd)

assert_parent(3, source_parent_dev, source_parent_ino)
assert_parent(4, destination_parent_dev, destination_parent_ino)
expected_source = (source_dev, source_ino, source_digest)
if snapshot(3, source_name, source_kind) != expected_source:
    raise RuntimeError("bound source file identity or digest changed")
try:
    os.stat(destination_name, dir_fd=4, follow_symlinks=False)
except FileNotFoundError:
    pass
else:
    raise FileExistsError("bound destination already exists")

if operation == "rename":
    rename_no_replace(3, source_name, 4, destination_name)
else:
    raise RuntimeError("unsupported directory-fd mutation")

assert_parent(3, source_parent_dev, source_parent_ino)
assert_parent(4, destination_parent_dev, destination_parent_ino)
try:
    os.stat(source_name, dir_fd=3, follow_symlinks=False)
except FileNotFoundError:
    pass
else:
    raise RuntimeError("bound rename source still exists")
if snapshot(4, destination_name, source_kind) != expected_source:
    raise RuntimeError("bound destination does not match its source")
os.fsync(3)
if source_parent_dev != destination_parent_dev or source_parent_ino != destination_parent_ino:
    os.fsync(4)
`

const directoryFdWriteProgram = String.raw`
import hashlib
import os
import stat
import sys

name, parent_dev, parent_ino, mode_text, expected_digest = sys.argv[1:]
if os.path.basename(name) != name:
    raise RuntimeError("directory-fd write accepts a basename only")
parent = os.fstat(3)
if not stat.S_ISDIR(parent.st_mode) or str(parent.st_dev) != parent_dev or str(parent.st_ino) != parent_ino:
    raise RuntimeError("bound write parent identity changed")
source = sys.stdin.buffer.read()
if hashlib.sha256(source).hexdigest() != expected_digest:
    raise RuntimeError("bound write stdin digest changed")
flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_NOFOLLOW", 0)
file_fd = os.open(name, flags, int(mode_text, 8), dir_fd=3)
try:
    offset = 0
    while offset < len(source):
        offset += os.write(file_fd, source[offset:])
    os.fsync(file_fd)
    value = os.fstat(file_fd)
    if not stat.S_ISREG(value.st_mode):
        raise RuntimeError("bound write did not create a regular file")
finally:
    os.close(file_fd)
os.fsync(3)
`

const directoryFdMkdirProgram = String.raw`
import os
import stat
import sys

name, parent_dev, parent_ino, mode_text = sys.argv[1:]
if os.path.basename(name) != name:
    raise RuntimeError("directory-fd mkdir accepts a basename only")
parent = os.fstat(3)
if not stat.S_ISDIR(parent.st_mode) or str(parent.st_dev) != parent_dev or str(parent.st_ino) != parent_ino:
    raise RuntimeError("bound mkdir parent identity changed")
os.mkdir(name, int(mode_text, 8), dir_fd=3)
value = os.stat(name, dir_fd=3, follow_symlinks=False)
if not stat.S_ISDIR(value.st_mode):
    raise RuntimeError("bound mkdir did not create a real directory")
os.fsync(3)
`

async function prepareDirectoryFdMutation({
  root,
  sourceRelativePath,
  destinationRelativePath,
  expectedSource,
  sourceKind = 'file',
  expectedSourceParentIdentity,
  expectedDestinationParentIdentity,
}) {
  const sourceParentRelativePath = relativeParent(sourceRelativePath)
  const destinationParentRelativePath = relativeParent(destinationRelativePath)
  const sourceParent = await openBoundDirectory(root, sourceParentRelativePath, expectedSourceParentIdentity)
  let destinationParent
  try {
    destinationParent = await openBoundDirectory(root, destinationParentRelativePath, expectedDestinationParentIdentity)
    await assertNoSymlink(root, sourceRelativePath)
    await assertNoSymlink(root, destinationRelativePath)
    let source
    if (sourceKind === 'directory') {
      const value = await lstat(path.join(root, sourceRelativePath))
      if (!value.isDirectory() || value.isSymbolicLink()) {
        throw new Error(`Scaffold bound mutation source is not a real directory: ${sourceRelativePath}`)
      }
      source = { identity: serializedIdentity(value), digest: '-', kind: 'directory' }
    } else {
      source = { ...await readNoFollow(path.join(root, sourceRelativePath)), kind: 'file' }
    }
    if (expectedSource) {
      const sourceChanged = source.kind === 'directory'
        ? !identitiesEqual(source.identity, expectedSource.identity)
        : source.source !== expectedSource.source ||
          source.digest !== expectedSource.digest ||
          !identitiesEqual(source.identity, expectedSource.identity)
      if (sourceChanged) throw new Error(`Scaffold bound mutation source changed: ${sourceRelativePath}`)
    }
    await assertStableDirectory(root, sourceParentRelativePath, sourceParent.identity)
    await assertStableDirectory(root, destinationParentRelativePath, destinationParent.identity)
    return {
      root,
      sourceRelativePath,
      destinationRelativePath,
      source,
      sourceParent,
      destinationParent,
    }
  } catch (error) {
    await sourceParent.handle.close()
    if (destinationParent) await destinationParent.handle.close()
    throw error
  }
}

async function closeDirectoryFdMutation(mutation) {
  const results = await Promise.allSettled([
    mutation.sourceParent.handle.close(),
    mutation.destinationParent.handle.close(),
  ])
  const rejected = results.find((result) => result.status === 'rejected')
  if (rejected) throw rejected.reason
}

async function assertDirectoryFdMutationPaths(mutation) {
  const sourceParentRelativePath = mutation.sourceParent.relativePath
  const destinationParentRelativePath = mutation.destinationParent.relativePath
  await assertNoSymlink(mutation.root, mutation.sourceRelativePath)
  await assertNoSymlink(mutation.root, mutation.destinationRelativePath)
  await assertStableDirectory(mutation.root, sourceParentRelativePath, mutation.sourceParent.identity)
  await assertStableDirectory(mutation.root, destinationParentRelativePath, mutation.destinationParent.identity)
}

async function commitDirectoryFdMutation(mutation, operation) {
  if (!directoryFdMutationPython) {
    throw new Error('Atomic directory-fd mutation runtime was not preflighted; refusing --write mutation')
  }
  await assertDirectoryFdMutationPaths(mutation)
  const arguments_ = [
    '-c',
    directoryFdMutationProgram,
    operation,
    mutation.source.kind,
    path.posix.basename(mutation.sourceRelativePath),
    path.posix.basename(mutation.destinationRelativePath),
    mutation.source.identity.dev,
    mutation.source.identity.ino,
    mutation.source.digest,
    mutation.sourceParent.identity.dev,
    mutation.sourceParent.identity.ino,
    mutation.destinationParent.identity.dev,
    mutation.destinationParent.identity.ino,
  ]
  let stderr = ''
  const result = await new Promise((resolve, reject) => {
    const child = spawn(directoryFdMutationPython, arguments_, {
      stdio: [
        'ignore',
        'ignore',
        'pipe',
        mutation.sourceParent.handle.fd,
        mutation.destinationParent.handle.fd,
      ],
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.once('error', reject)
    child.once('close', (status, signal) => resolve({ status, signal }))
  })
  if (result.status !== 0) {
    throw new Error(
      `Atomic directory-fd ${operation} failed (status=${result.status}, signal=${result.signal ?? 'none'}${stderr.trim() ? `, stderr=${stderr.trim()}` : ''})`,
    )
  }
  await assertDirectoryFdMutationPaths(mutation)
  const destination = mutation.source.kind === 'directory'
    ? { identity: serializedIdentity(await lstat(path.join(mutation.root, mutation.destinationRelativePath))) }
    : await readNoFollow(path.join(mutation.root, mutation.destinationRelativePath))
  const destinationChanged = mutation.source.kind === 'directory'
    ? !identitiesEqual(destination.identity, mutation.source.identity)
    : destination.source !== mutation.source.source ||
      destination.digest !== mutation.source.digest ||
      !identitiesEqual(destination.identity, mutation.source.identity)
  if (destinationChanged) throw new Error(`Atomic directory-fd ${operation} destination could not be verified`)
  if (await optionalLstat(path.join(mutation.root, mutation.sourceRelativePath))) {
    throw new Error('Atomic directory-fd rename source still exists after mutation')
  }
}

async function finishDirectoryFdMutation(mutation, operation) {
  let mutationError
  try {
    await commitDirectoryFdMutation(mutation, operation)
  } catch (error) {
    mutationError = error
  }
  try {
    await closeDirectoryFdMutation(mutation)
  } catch (error) {
    if (!mutationError) mutationError = error
  }
  if (mutationError) throw mutationError
}

async function identityBoundRenameDirectory({
  root,
  sourceRelativePath,
  destinationRelativePath,
  expectedSourceIdentity,
  expectedSourceParentIdentity,
  expectedDestinationParentIdentity,
  beforeMutation,
}) {
  const mutation = await prepareDirectoryFdMutation({
    root,
    sourceRelativePath,
    destinationRelativePath,
    sourceKind: 'directory',
    expectedSource: expectedSourceIdentity ? { identity: expectedSourceIdentity } : undefined,
    expectedSourceParentIdentity,
    expectedDestinationParentIdentity,
  })
  let delegated = false
  try {
    await beforeMutation?.()
    delegated = true
    await finishDirectoryFdMutation(mutation, 'rename')
  } finally {
    if (!delegated) await closeDirectoryFdMutation(mutation).catch(() => undefined)
  }
}

async function compareAndSwapFile({
  root,
  transactionRelativePath,
  journal,
  relativePath,
  expectedSource,
  nextSource,
  parentIdentity,
  boundaryName,
  hooks,
}) {
  const parentRelative = path.posix.dirname(relativePath) === '.' ? '' : path.posix.dirname(relativePath)
  await assertStableDirectory(root, parentRelative, parentIdentity)
  const artifactBase = boundaryName.replaceAll(/[^a-z0-9-]/g, '-')
  const oldRelativePath = `${transactionRelativePath}/cas/${artifactBase}.old`
  const nextRelativePath = `${transactionRelativePath}/cas/${artifactBase}.next`
  const casParentRelativePath = `${transactionRelativePath}/cas`
  await ensureDirectory(root, casParentRelativePath)
  const casParentIdentity = await directoryIdentity(root, casParentRelativePath)
  const existingNext = await optionalLstat(path.join(root, nextRelativePath))
  if (existingNext) {
    if ((await readNoFollow(path.join(root, nextRelativePath))).source !== nextSource) {
      throw new Error(`Scaffold CAS next artifact changed: ${nextRelativePath}`)
    }
  } else {
    await writeDurableNewFile(root, nextRelativePath, nextSource)
  }
  await updateJournal(root, transactionRelativePath, journal, journal.phase, journal.nextAction, hooks)

  let status = await currentSourceStatus(path.join(root, relativePath), expectedSource, nextSource)
  if (status === 'concurrent') throw new Error(`${relativePath} contains a concurrent edit; transaction preserved`)
  if (status === 'original') {
    if (expectedSource === undefined) {
      await callBoundary(hooks, `${boundaryName}:before-final-compare`, { root, relativePath })
      await assertStableDirectory(root, parentRelative, parentIdentity)
      if (await optionalLstat(path.join(root, relativePath))) {
        throw new Error(`${relativePath} appeared concurrently before no-replace installation`)
      }
      status = 'missing'
    } else {
    const initial = await readNoFollow(path.join(root, relativePath))
    await callBoundary(hooks, `${boundaryName}:before-final-compare`, { root, relativePath })
    await assertStableDirectory(root, parentRelative, parentIdentity)
    const final = await readNoFollow(path.join(root, relativePath))
    if (final.source !== expectedSource || !identitiesEqual(final.identity, initial.identity)) {
      throw new Error(`${relativePath} changed concurrently before replacement`)
    }
    if (await optionalLstat(path.join(root, oldRelativePath))) {
      throw new Error(`Scaffold CAS quarantine already exists: ${oldRelativePath}`)
    }
    const quarantineMutation = await prepareDirectoryFdMutation({
      root,
      sourceRelativePath: relativePath,
      destinationRelativePath: oldRelativePath,
      expectedSource: final,
      expectedSourceParentIdentity: parentIdentity,
      expectedDestinationParentIdentity: casParentIdentity,
    })
    let delegated = false
    try {
      await callBoundary(hooks, `${boundaryName}:after-final-check-before-quarantine`, { root, relativePath })
      delegated = true
      await finishDirectoryFdMutation(quarantineMutation, 'rename')
    } finally {
      if (!delegated) await closeDirectoryFdMutation(quarantineMutation).catch(() => undefined)
    }
    const captured = await readNoFollow(path.join(root, oldRelativePath))
    if (captured.source !== expectedSource || !identitiesEqual(captured.identity, final.identity)) {
      let restoreError
      try {
        const restoreRelativePath = `.codex-local/scaffold-install-staging/${journal.operationId}-${artifactBase}-${randomBytes(6).toString('hex')}.restore`
        await writeDurableNewFile(root, restoreRelativePath, captured.source)
        const restoreMutation = await prepareDirectoryFdMutation({
          root,
          sourceRelativePath: restoreRelativePath,
          destinationRelativePath: relativePath,
          expectedDestinationParentIdentity: parentIdentity,
        })
        await finishDirectoryFdMutation(restoreMutation, 'rename')
      } catch (error) {
        restoreError = error
      }
      throw new Error(
        `${relativePath} changed in the final compare-to-quarantine window; captured content preserved`,
        restoreError ? { cause: restoreError } : undefined,
      )
    }
    status = 'missing'
    }
  }
  if (status === 'missing') {
    if (expectedSource !== undefined) {
      const captured = await readNoFollow(path.join(root, oldRelativePath))
      if (captured.source !== expectedSource) {
        throw new Error(`${relativePath} CAS quarantine does not contain the expected source`)
      }
    }
    const installRelativePath = `.codex-local/scaffold-install-staging/${journal.operationId}-${artifactBase}-${randomBytes(6).toString('hex')}.next`
    await writeDurableNewFile(root, installRelativePath, nextSource)
    const installMutation = await prepareDirectoryFdMutation({
      root,
      sourceRelativePath: installRelativePath,
      destinationRelativePath: relativePath,
      expectedDestinationParentIdentity: parentIdentity,
    })
    let delegated = false
    try {
      await callBoundary(hooks, `${boundaryName}:after-quarantine-before-install`, { root, relativePath })
      await assertNoSymlink(root, oldRelativePath)
      await assertStableDirectory(root, casParentRelativePath, casParentIdentity)
      delegated = true
      await finishDirectoryFdMutation(installMutation, 'rename')
    } catch (error) {
      throw new Error(`${relativePath} reappeared before identity-bound CAS installation`, { cause: error })
    } finally {
      if (!delegated) await closeDirectoryFdMutation(installMutation).catch(() => undefined)
    }
  }
  const written = await readNoFollow(path.join(root, relativePath))
  if (written.source !== nextSource) throw new Error(`${relativePath} identity-bound replacement could not be verified`)
}

async function currentSourceStatus(file, originalSource, nextSource) {
  let current
  try {
    current = await readNoFollow(file)
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      return originalSource === undefined ? 'original' : 'missing'
    }
    throw error
  }
  if (current.source === originalSource) return 'original'
  if (current.source === nextSource) return 'next'
  return 'concurrent'
}

async function retireCreatedFile({
  root,
  transactionRelativePath,
  journal,
  relativePath,
  expectedSource,
  parentIdentity,
  boundaryName,
  hooks,
}) {
  const parentRelative = relativeParent(relativePath)
  await assertStableDirectory(root, parentRelative, parentIdentity)
  const artifactBase = boundaryName.replaceAll(/[^a-z0-9-]/g, '-')
  const oldRelativePath = `${transactionRelativePath}/cas/${artifactBase}.old`
  const casParentRelativePath = `${transactionRelativePath}/cas`
  await ensureDirectory(root, casParentRelativePath)
  const casParentIdentity = await directoryIdentity(root, casParentRelativePath)
  await updateJournal(root, transactionRelativePath, journal, journal.phase, journal.nextAction, hooks)

  const status = await currentSourceStatus(path.join(root, relativePath), undefined, expectedSource)
  if (status === 'original') return
  if (status === 'concurrent') {
    throw new Error(`${relativePath} contains a concurrent edit; created artifact was preserved for manual recovery`)
  }
  const initial = await readNoFollow(path.join(root, relativePath))
  await callBoundary(hooks, `${boundaryName}:before-final-compare`, { root, relativePath })
  await assertStableDirectory(root, parentRelative, parentIdentity)
  const final = await readNoFollow(path.join(root, relativePath))
  if (final.source !== expectedSource || !identitiesEqual(final.identity, initial.identity)) {
    throw new Error(`${relativePath} changed concurrently before created-artifact retirement`)
  }
  if (await optionalLstat(path.join(root, oldRelativePath))) {
    const retained = await readNoFollow(path.join(root, oldRelativePath))
    if (retained.source === expectedSource && !(await optionalLstat(path.join(root, relativePath)))) return
    throw new Error(`Scaffold created-artifact quarantine already exists: ${oldRelativePath}`)
  }
  const mutation = await prepareDirectoryFdMutation({
    root,
    sourceRelativePath: relativePath,
    destinationRelativePath: oldRelativePath,
    expectedSource: final,
    expectedSourceParentIdentity: parentIdentity,
    expectedDestinationParentIdentity: casParentIdentity,
  })
  let delegated = false
  try {
    await callBoundary(hooks, `${boundaryName}:after-final-check-before-quarantine`, { root, relativePath })
    delegated = true
    await finishDirectoryFdMutation(mutation, 'rename')
  } finally {
    if (!delegated) await closeDirectoryFdMutation(mutation).catch(() => undefined)
  }
  const retained = await readNoFollow(path.join(root, oldRelativePath))
  if (retained.source !== expectedSource || !identitiesEqual(retained.identity, final.identity)) {
    throw new Error(`${relativePath} created-artifact retirement could not be verified`)
  }
  await callBoundary(hooks, `${boundaryName}:after-quarantine-before-retire`, { root, relativePath })
}

export { closeDirectoryFdMutation, compareAndSwapFile, currentSourceStatus, directoryFdMkdirProgram, directoryFdMutationProgram, directoryFdWriteProgram, finishDirectoryFdMutation, identityBoundRenameDirectory, prepareDirectoryFdMutation, retireCreatedFile }
