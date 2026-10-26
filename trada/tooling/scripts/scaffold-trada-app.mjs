import { accessSync, constants as fsConstants, readFileSync, statSync } from 'node:fs'
import { execFile, spawn } from 'node:child_process'
import {
  cp,
  lstat,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { evaluateDependencyBoundaries } from './check-boundaries.mjs'
import {
  evaluateAppManifestArtifacts,
  regenerateAppManifestArtifacts,
} from '../../foundation/shared/scripts/generate-app-manifest.mjs'

const defaultRepositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const manifestRelativePath = 'trada/foundation/shared/src/app-manifest.json'
const transactionRootRelativePath = '.codex-local/scaffold-transactions'
const lockRelativePath = '.codex-local/scaffold.lock'
const lockOwnerRelativePath = '.codex-local/scaffold.lock.owner.json'
const lockOwnerRecordsRelativePath = '.codex-local/scaffold-owner-records'
const journalGenerationPattern = /^journal\.(\d{6})\.json$/
const ownerGenerationPattern = /^owner\.(\d{6})\.json$/
const ownershipMarkerFileName = 'ownership.json'
const reservedPublicRoutePaths = new Set(['/trada/login', '/trada/account-center'])
const execFileAsync = promisify(execFile)
let directoryFdMutationPython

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

const workspaceVerificationModules = [
  '@eslint/js',
  '@testing-library/jest-dom',
  '@testing-library/jest-dom/vitest',
  '@testing-library/react',
  '@trada/ui/motion.css',
  '@trada/ui/shell',
  '@trada/ui/states',
  '@trada/ui/styles.css',
  '@trada/ui/surfaces',
  '@types/express/package.json',
  '@types/node/package.json',
  '@types/react/package.json',
  '@types/react-dom/package.json',
  '@types/supertest/package.json',
  '@vitejs/plugin-react',
  'concurrently',
  'eslint',
  'eslint-plugin-react-hooks',
  'eslint-plugin-react-refresh',
  'express',
  'globals',
  'jsdom',
  'lucide-react',
  'react',
  'react/jsx-runtime',
  'react-dom/client',
  'supertest',
  'tsx',
  'typescript',
  'typescript-eslint',
  'vite',
  'vitest',
  'vitest/config',
]

const aggregateScripts = [
  { names: ['build:web:apps', 'build:web'], layer: 'frontend', commandFor: (workspace, scriptName) => `npm --workspace ./${workspace} run ${scriptName.endsWith(':apps') ? 'build:workspace' : 'build'}` },
  { names: ['build:api:apps', 'build:api'], layer: 'backend', commandFor: (workspace, scriptName) => `npm --workspace ./${workspace} run ${scriptName.endsWith(':apps') ? 'build:workspace' : 'build'}` },
  { names: ['lint:web:prepared','lint:web'], layer: 'frontend', commandFor: (workspace) => `npm --workspace ./${workspace} run lint --if-present` },
  { names: ['lint:api:prepared','lint:api'], layer: 'backend', commandFor: (workspace) => `npm --workspace ./${workspace} run lint --if-present` },
  { names: ['test:web:prepared','test:web'], layer: 'frontend', commandFor: (workspace) => `npm --workspace ./${workspace} run test:run --if-present` },
  { names: ['test:api:prepared','test:api'], layer: 'backend', commandFor: (workspace) => `npm --workspace ./${workspace} run test:run --if-present` },
]

const transactionPhaseRank = {
  staged: 0,
  'frontend-committed': 1,
  'backend-committed': 2,
  'manifest-committed': 3,
  'root-package-committed': 4,
  'artifacts-committed': 5,
  'checks-complete': 6,
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function json(value) {
  return `${JSON.stringify(value, null, 2)}\n`
}

function tsString(value) {
  return JSON.stringify(value)
}

function htmlText(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function requiredText(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${field} is required`)
  }
  return value.trim()
}

function validateKey(value) {
  const key = requiredText(value, 'key')
  if (!/^[a-z][a-z0-9-]*$/.test(key)) {
    throw new Error('key must be lowercase kebab-case and may not contain traversal characters')
  }
  if (key.length > 48) {
    throw new Error('key must be 48 characters or fewer')
  }
  return key
}

function validateLabel(value) {
  const label = requiredText(value, 'label')
  if (label.length > 100 || /[\u0000-\u001f\u007f]/.test(label)) {
    throw new Error('label must be 100 characters or fewer and contain no control characters')
  }
  return label
}

function validatePort(value) {
  const port = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('port must be an integer between 1 and 65535')
  }
  return port
}

function validateRoutePath(value, field, trailingSlash) {
  const routePath = requiredText(value, field)
  if (!routePath.startsWith('/') || routePath.includes('\\') || routePath.includes('?') || routePath.includes('#')) {
    throw new Error(`${field} must be an absolute URL path without query, hash, or backslash characters`)
  }
  if (routePath.includes('%')) {
    throw new Error(`${field} may not contain encoded path characters`)
  }
  if (routePath.includes('//') || routePath.split('/').some((segment) => segment === '.' || segment === '..')) {
    throw new Error(`${field} may not contain traversal or empty path segments`)
  }
  if (trailingSlash !== routePath.endsWith('/')) {
    throw new Error(`${field} must ${trailingSlash ? '' : 'not '}end with a slash`)
  }
  if (path.posix.normalize(routePath) !== routePath) {
    throw new Error(`${field} must be a normalized path without traversal`)
  }
  return routePath
}

function pathsOverlap(left, right) {
  const leftSegments = left.replace(/^\//, '').replace(/\/$/, '').split('/')
  const rightSegments = right.replace(/^\//, '').replace(/\/$/, '').split('/')
  const sharedLength = Math.min(leftSegments.length, rightSegments.length)
  return leftSegments.slice(0, sharedLength).every((segment, index) => segment === rightSegments[index])
}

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

function resolveWorkspaceVerificationToolchain(root) {
  const targetRequire = createRequire(path.join(root, 'package.json'))
  const missing = []
  for (const specifier of workspaceVerificationModules) {
    try {
      const resolved = targetRequire.resolve(specifier)
      if (!statSync(resolved).isFile()) throw new Error('not a regular file')
      accessSync(resolved, fsConstants.R_OK)
    } catch (error) {
      if (error && typeof error === 'object' && (error.code === 'MODULE_NOT_FOUND' || error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED')) {
        missing.push(specifier)
        continue
      }
      throw error
    }
  }
  if (missing.length > 0) {
    throw new Error(`Workspace verification toolchain is unavailable; no files were written. Missing: ${missing.join(', ')}`)
  }
  const executablePackages = {
    typescript: 'tsc',
    eslint: 'eslint',
    vite: 'vite',
    vitest: 'vitest',
    tsx: 'tsx',
    concurrently: 'concurrently',
  }
  const executables = {}
  for (const [packageName, binaryName] of Object.entries(executablePackages)) {
    const packageJsonPath = targetRequire.resolve(`${packageName}/package.json`)
    const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'))
    const relativeExecutable = typeof packageJson.bin === 'string'
      ? packageJson.bin
      : packageJson.bin?.[binaryName]
    if (typeof relativeExecutable !== 'string' || !relativeExecutable) {
      throw new Error(`Workspace verification toolchain is unavailable; no files were written. Missing ${binaryName} executable declaration`)
    }
    executables[binaryName] = path.resolve(path.dirname(packageJsonPath), relativeExecutable)
  }
  for (const [name, executable] of Object.entries(executables)) {
    try {
      if (!statSync(executable).isFile()) throw new Error('not a regular file')
      accessSync(executable, fsConstants.R_OK)
    } catch (error) {
      throw new Error(`Workspace verification toolchain is unavailable; no files were written. Invalid ${name}: ${executable}`, { cause: error })
    }
  }
  return {
    tscPath: executables.tsc,
    eslintPath: executables.eslint,
  }
}

function resolvePathExecutable(name) {
  for (const directory of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!directory) continue
    const candidate = path.resolve(directory, name)
    try {
      if (!statSync(candidate).isFile()) continue
      accessSync(candidate, fsConstants.X_OK)
      return candidate
    } catch {
      // Continue searching the target process PATH.
    }
  }
  return undefined
}

async function preflightWorkspaceVerification(root) {
  const toolchain = resolveWorkspaceVerificationToolchain(root)
  try {
    const sharedPackage = JSON.parse((await readNoFollow(path.join(root, 'trada/foundation/shared/package.json'))).source)
    for (const [specifier, sourcePath] of [
      ['./appManifest', 'trada/foundation/shared/src/appManifest.ts'],
      ['./runtimeTopology', 'trada/foundation/shared/src/runtimeTopology.ts'],
    ]) {
      if (!sharedPackage.exports?.[specifier]?.default || !sharedPackage.exports?.[specifier]?.types) {
        throw new Error(`missing ${specifier} export`)
      }
      await assertNoSymlink(root, sourcePath)
      await readNoFollow(path.join(root, sourcePath))
    }
  } catch (error) {
    throw new Error('Workspace verification Shared source contract is unavailable; no files were written', { cause: error })
  }
  for (const relativePath of [
    'trada/tooling/config-presets/eslint.js',
    'trada/tooling/config-presets/tsconfig/node-app.json',
    'trada/tooling/config-presets/tsconfig/react-app.json',
    'trada/tooling/config-presets/vite.ts',
  ]) {
    try {
      await assertNoSymlink(root, relativePath)
      await readNoFollow(path.join(root, relativePath))
    } catch (error) {
      throw new Error(`Workspace verification preset is unavailable; no files were written: ${relativePath}`, { cause: error })
    }
  }
  const pythonExecutable = resolvePathExecutable('python3')
  if (!pythonExecutable) {
    throw new Error('Atomic directory-fd mutation runtime is unavailable; no files were written: python3')
  }
  try {
    await Promise.all([
      execFileAsync(pythonExecutable, ['-c', directoryFdMutationProgram, 'probe']),
      execFileAsync(pythonExecutable, ['-c', advisoryLockProgram, 'probe']),
    ])
  } catch (error) {
    throw new Error('Atomic scaffold runtime lacks verified no-replace-renameat or fcntl.flock support; no files were written', { cause: error })
  }
  directoryFdMutationPython = pythonExecutable
  return toolchain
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

async function callBoundary(hooks, name, context = {}) {
  await hooks?.onBoundary?.(name, context)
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

function validateCurrentManifest(manifest) {
  if (!isRecord(manifest) || manifest.schemaVersion !== 1 || !Array.isArray(manifest.apps)) {
    throw new Error('Current app manifest must contain schemaVersion 1 and an apps array')
  }
  const identities = {
    key: new Set(),
    technicalKey: new Set(),
    localPort: new Set(),
    packageName: new Set(),
    workspace: new Set(),
    publicBasePath: new Set(),
    apiBasePath: new Set(),
  }
  for (const [index, app] of manifest.apps.entries()) {
    if (!isRecord(app) || !isRecord(app.frontend) || !isRecord(app.backend)) {
      throw new Error(`Current app manifest apps[${index}] is invalid`)
    }
    for (const field of ['key', 'technicalKey', 'publicBasePath', 'apiBasePath']) {
      requiredText(app[field], `Current app manifest apps[${index}].${field}`)
    }
    validateKey(app.key)
    validateKey(app.technicalKey)
    validateRoutePath(app.publicBasePath, `Current app manifest apps[${index}].publicBasePath`, true)
    validateRoutePath(app.apiBasePath, `Current app manifest apps[${index}].apiBasePath`, false)
    if (app.apiBasePath !== `${app.publicBasePath.slice(0, -1)}/api`) {
      throw new Error(`Current app manifest apps[${index}] has a non-canonical API path`)
    }
    for (const [layer, workspace] of [['frontend', app.frontend], ['backend', app.backend]]) {
      requiredText(workspace.workspace, `Current app manifest apps[${index}].${layer}.workspace`)
      requiredText(workspace.packageName, `Current app manifest apps[${index}].${layer}.packageName`)
      if (!workspace.workspace.startsWith(`${layer}/apps/`) || workspace.workspace.includes('..')) {
        throw new Error(`Current app manifest apps[${index}].${layer}.workspace is unsafe`)
      }
    }
    const port = validatePort(app.localPort)
    for (const [field, value] of [
      ['key', app.key],
      ['technicalKey', app.technicalKey],
      ['localPort', port],
      ['publicBasePath', app.publicBasePath],
      ['apiBasePath', app.apiBasePath],
      ['packageName', app.frontend.packageName],
      ['packageName', app.backend.packageName],
      ['workspace', app.frontend.workspace],
      ['workspace', app.backend.workspace],
    ]) {
      if (identities[field].has(value)) {
        throw new Error(`Current app manifest has duplicate ${field}: ${value}`)
      }
      identities[field].add(value)
    }
  }
  return manifest
}

function assertNoManifestCollision(manifest, entry) {
  for (const current of manifest.apps) {
    if (current.key === entry.key) throw new Error(`key is already registered: ${entry.key}`)
    if (current.technicalKey === entry.technicalKey) {
      throw new Error(`technicalKey is already registered: ${entry.technicalKey}`)
    }
    if (current.localPort === entry.localPort) throw new Error(`port is already registered: ${entry.localPort}`)
    if (
      current.frontend.packageName === entry.frontend.packageName ||
      current.backend.packageName === entry.frontend.packageName ||
      current.frontend.packageName === entry.backend.packageName ||
      current.backend.packageName === entry.backend.packageName
    ) {
      throw new Error('packageName is already registered')
    }
    if (
      current.frontend.workspace === entry.frontend.workspace ||
      current.backend.workspace === entry.frontend.workspace ||
      current.frontend.workspace === entry.backend.workspace ||
      current.backend.workspace === entry.backend.workspace
    ) {
      throw new Error('workspace is already registered')
    }
    if (pathsOverlap(current.apiBasePath, entry.apiBasePath)) {
      throw new Error(`API path overlaps an existing App: ${current.apiBasePath}`)
    }
    if (pathsOverlap(current.publicBasePath, entry.publicBasePath)) {
      throw new Error(`public path overlaps an existing App: ${current.publicBasePath}`)
    }
  }
}

function workspacePatternCovers(workspaces, workspace) {
  return workspaces.some((pattern) => {
    if (pattern === workspace) return true
    if (!pattern.endsWith('/*')) return false
    const base = pattern.slice(0, -2)
    return path.posix.dirname(workspace) === base
  })
}

function appendAggregateScript(scripts, name, command) {
  const current = scripts[name]
  if (typeof current !== 'string' || !current.trim()) {
    throw new Error(`Root package script ${name} is missing; refusing to invent an aggregate workflow`)
  }
  if (current.includes(command)) {
    throw new Error(`Root package script ${name} already includes the new workspace`)
  }
  scripts[name] = `${current} && ${command}`
}

function renderFrontendApp({ key, label }) {
  return `import { useEffect, useState } from 'react'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { AppShell } from '@trada/ui/shell'
import { EmptyState } from '@trada/ui/states'
import { Page } from '@trada/ui/surfaces'

const APP_KEY = ${tsString(key)}
const APP_LABEL = ${tsString(label)}
const NAVIGATION = [{ view: 'overview', label: '概览' }] as const
type View = (typeof NAVIGATION)[number]['view']

function readViewFromUrl(): View {
  const requested = new URLSearchParams(window.location.search).get('view')
  return NAVIGATION.some((item) => item.view === requested) ? requested as View : 'overview'
}

function replaceViewInUrl(view: View) {
  const params = new URLSearchParams(window.location.search)
  params.set('view', view)
  const search = params.toString()
  window.history.replaceState(window.history.state, '', window.location.pathname + (search ? '?' + search : '') + window.location.hash)
}

export default function App() {
  const [collapsed, setCollapsed] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [view, setView] = useState<View>(readViewFromUrl)
  useEffect(() => { replaceViewInUrl(view) }, [view])
  const navigation = NAVIGATION.map((item) => (
    <button
      aria-current={view === item.view ? 'page' : undefined}
      className={view === item.view ? 'scaffold-nav__item scaffold-nav__item--active' : 'scaffold-nav__item'}
      key={item.view}
      onClick={() => setView(item.view)}
      type="button"
    >
      {item.label}
    </button>
  ))

  return (
    <AppShell
      appSwitchOptions={[]}
      brand={{ title: APP_LABEL, subtitle: '待接入业务能力' }}
      collapsed={collapsed}
      footer={<span>尚未接入 PassAuth</span>}
      version={getAppReleaseVersion(APP_KEY)}
      mobile={{
        menuOpen,
        onToggleMenu: () => setMenuOpen((value) => !value),
        menu: navigation,
      }}
      nav={<nav aria-label={APP_LABEL + ' 主导航'} className="scaffold-nav">{navigation}</nav>}
      onToggleCollapsed={() => setCollapsed((value) => !value)}
    >
      <Page title={APP_LABEL}>
        <EmptyState
          title={APP_LABEL + ' 尚未启用'}
          message="先在本 App 内实现并验证认证、权限与数据边界，再申请接入运行时和软件切换入口。"
        />
      </Page>
    </AppShell>
  )
}
`
}

function renderScaffoldFavicon() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" rx="7" fill="#15241f"/>
  <path d="M8 8h16v4h-6v13h-4V12H8z" fill="#f1f5ec"/>
</svg>
`
}

function renderFiles(entry) {
  const { key, label, localPort } = entry
  const routeSlug = entry.publicBasePath.slice('/trada/'.length, -1)
  const frontendPackage = {
    name: entry.frontend.packageName,
    private: true,
    version: '0.1.0',
    type: 'module',
    engines: { node: '>=22.16.0' },
    scripts: {
      dev: 'vite --host 127.0.0.1',
      build: 'npm --prefix ../../../trada/foundation/shared run build && npm run build:workspace',
      'build:workspace': 'tsc -b && vite build',
      test: 'vitest',
      'test:run': 'vitest run --fileParallelism=false',
      lint: 'eslint .',
    },
    dependencies: {
      '@trada/shared': 'file:../../../trada/foundation/shared',
      '@trada/ui': 'file:../../packages/ui',
      'lucide-react': '^1.8.0',
      react: '^19.2.4',
      'react-dom': '^19.2.4',
    },
    devDependencies: {
      '@eslint/js': '^9.39.4',
      '@testing-library/jest-dom': '^6.9.1',
      '@testing-library/react': '^16.3.2',
      '@types/node': '^24.12.0',
      '@types/react': '^19.2.14',
      '@types/react-dom': '^19.2.3',
      '@vitejs/plugin-react': '^6.0.1',
      eslint: '^9.39.4',
      'eslint-plugin-react-hooks': '^7.0.1',
      'eslint-plugin-react-refresh': '^0.5.2',
      globals: '^17.4.0',
      jsdom: '^29.0.1',
      typescript: '~5.9.3',
      'typescript-eslint': '^8.57.0',
      vite: '^8.0.1',
      vitest: '^4.1.2',
    },
  }
  const backendPackage = {
    name: entry.backend.packageName,
    private: true,
    version: '0.1.0',
    type: 'module',
    engines: { node: '>=22.16.0' },
    scripts: {
      dev: 'tsx watch server/index.ts',
      start: 'node dist-server/server/index.js',
      build: 'npm --prefix ../../../trada/foundation/shared run build && npm run build:workspace',
      'build:workspace': 'tsc -p tsconfig.json',
      test: 'vitest',
      'test:run': 'vitest run --fileParallelism=false',
      lint: 'eslint .',
    },
    dependencies: {
      '@trada/shared': 'file:../../../trada/foundation/shared',
      express: '^5.2.1',
    },
    devDependencies: {
      '@eslint/js': '^9.39.4',
      '@types/express': '^5.0.6',
      '@types/node': '^24.12.0',
      '@types/supertest': '^7.2.0',
      eslint: '^9.39.4',
      globals: '^17.4.0',
      supertest: '^7.2.2',
      tsx: '^4.21.0',
      typescript: '~5.9.3',
      'typescript-eslint': '^8.57.0',
      vitest: '^4.1.2',
    },
  }
  const frontendReadme = `# ${label} frontend

This workspace is a generated, disabled operating shell. It intentionally has no local profile, RBAC, database, Feishu integration, business API client, App switch registration, or deployment wiring.

Before changing \`runtimeEnabled\` or \`grantable\`, implement and test this App's own PassAuth adapter, server-side permissions, data ownership, error states, and user workflow. Do not inherit another App's business rules merely because its screens or vendor integrations look similar.
`
  const backendReadme = `# ${label} backend

Only \`GET /api/health\` exists. No business routes are registered.

Keep authentication, authorization, repositories, migrations, backups, uploads, audit records, secrets, third-party Apps, and business workflows local to this App. Add a PassAuth/module-grant adapter and server-side permission tests before exposing any business endpoint. Enabling the manifest does not configure Nginx, systemd, production deployment, or the App switch.

Before activation, inventory databases, uploads, durable jobs and external asset references. Complete maintenance, deployment/daily backup, retention verification and recovery coverage under [backup maintenance](../../../trada/docs/ops/backup-maintenance.md). Explicitly declare ephemeral storage when applicable. The release coverage gate blocks missing operational adapters; this scaffold remains disabled and never installs production maintenance tools.

Add \`@trada/contracts\` only for a real cross-package DTO, and \`@trada/backend-kit\` only for an already-proven shared request invariant. The scaffold does not add unused dependencies or guess a generic Express/Feishu/business layer.
`

  return new Map([
    [`frontend/apps/${key}/package.json`, json(frontendPackage)],
    [`frontend/apps/${key}/README.md`, frontendReadme],
    [`frontend/apps/${key}/.env.example`, '# Public VITE_* values only. No runtime variables are required by the disabled shell.\n'],
    [`frontend/apps/${key}/index.html`, `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <link rel="icon" type="image/svg+xml" href="./assets/favicon.svg" />
    <title>${htmlText(label)}</title>
  </head>
  <body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body>
</html>
`],
    [`frontend/apps/${key}/public/assets/favicon.svg`, renderScaffoldFavicon()],
    [`frontend/apps/${key}/eslint.config.js`, "import { tradaReactEslintConfig } from '../../../trada/tooling/config-presets/eslint.js'\n\nexport default tradaReactEslintConfig()\n"],
    [`frontend/apps/${key}/tsconfig.json`, json({ files: [], references: [{ path: './tsconfig.app.json' }] })],
    [`frontend/apps/${key}/tsconfig.app.json`, json({
      extends: '../../../trada/tooling/config-presets/tsconfig/react-app.json',
      compilerOptions: {
        tsBuildInfoFile: './node_modules/.tmp/tsconfig.app.tsbuildinfo',
        noUnusedLocals: true,
        noUnusedParameters: true,
        noFallthroughCasesInSwitch: true,
        types: ['vitest/globals', '@testing-library/jest-dom'],
      },
      include: ['src', 'vite.config.ts'],
    })],
    [`frontend/apps/${key}/vite.config.ts`, `import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { defaultViteApiProxyTarget } from '@trada/shared/runtimeTopology'
import { createTradaApiProxy } from '../../../trada/tooling/config-presets/vite'

const apiProxyTarget = process.env.${key.replaceAll('-', '_').toUpperCase()}_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget(${tsString(key)})
const passAuthApiProxyTarget = process.env.PASSAUTH_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('passauth')

export default defineConfig({
  base: './',
  plugins: [react()],
  server: { proxy: createTradaApiProxy({ application: ${tsString(routeSlug)}, apiProxyTarget, passAuthApiProxyTarget }) },
  test: { environment: 'jsdom', setupFiles: './src/test/setup.ts', globals: true },
})
`],
    [`frontend/apps/${key}/src/main.tsx`, `import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import App from './App'
import '@trada/ui/motion.css'
import '@trada/ui/styles.css'
import './styles.css'

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
`],
    [`frontend/apps/${key}/src/App.tsx`, renderFrontendApp({ key, label })],
    [`frontend/apps/${key}/src/styles.css`, `.scaffold-nav { display: grid; gap: 6px; }
.scaffold-nav__item { width: 100%; min-height: 36px; padding: 9px 10px; border: 0; border-radius: 7px; color: inherit; background: transparent; font: inherit; text-align: left; cursor: pointer; }
.scaffold-nav__item--active { color: var(--color-sidebar-active-text, #dcefce); background: var(--color-sidebar-hover, rgba(205, 231, 196, .16)); }
`],
    [`frontend/apps/${key}/src/App.test.tsx`, `import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import App from './App'

describe(${tsString(`${label} disabled shell`)}, () => {
  beforeEach(() => { window.history.replaceState(null, '', ${tsString(entry.publicBasePath)}) })

  it('renders the shared shell and disabled state', () => {
    render(<App />)
    expect(screen.getByRole('heading', { name: ${tsString(label)} })).toBeInTheDocument()
    expect(screen.getByText(${tsString(`${label} 尚未启用`)})).toBeInTheDocument()
  })

  it('keeps the current navigation value in the URL without losing unrelated state', async () => {
    window.history.replaceState(null, '', ${tsString(`${entry.publicBasePath}?view=retired&filter=mine#latest`)})

    render(<App />)

    expect(screen.getByRole('button', { name: '概览' })).toHaveAttribute('aria-current', 'page')
    await waitFor(() => expect(window.location.search).toBe('?view=overview&filter=mine'))
    expect(window.location.hash).toBe('#latest')
  })
})
`],
    [`frontend/apps/${key}/src/test/setup.ts`, "import '@testing-library/jest-dom/vitest'\n"],
    [`backend/apps/${key}/package.json`, json(backendPackage)],
    [`backend/apps/${key}/README.md`, backendReadme],
    [`backend/apps/${key}/.env.example`, `HOST=127.0.0.1\nPORT=${localPort}\n`],
    [`backend/apps/${key}/eslint.config.js`, "import { tradaNodeEslintConfig } from '../../../trada/tooling/config-presets/eslint.js'\n\nexport default tradaNodeEslintConfig()\n"],
    [`backend/apps/${key}/tsconfig.json`, json({
      extends: '../../../trada/tooling/config-presets/tsconfig/node-app.json',
      compilerOptions: {
        tsBuildInfoFile: './node_modules/.tmp/tsconfig.server.tsbuildinfo',
        outDir: 'dist-server',
        rootDir: '.',
        noEmit: false,
        noUnusedLocals: true,
        noUnusedParameters: true,
      },
      include: ['server/**/*.ts'],
      exclude: ['**/*.test.ts'],
    })],
    [`backend/apps/${key}/server/createApp.ts`, `import express from 'express'
import { getTradaApp } from '@trada/shared/appManifest'

const appDefinition = getTradaApp(${tsString(key)})

/** Health-only service. No business routes are registered by the scaffold. */
export function createApp() {
  const app = express()
  app.disable('x-powered-by')
  app.get('/api/health', (_request, response) => {
    response.json({ status: 'ok', app: appDefinition.key, runtimeEnabled: appDefinition.runtimeEnabled })
  })
  return app
}
`],
    [`backend/apps/${key}/server/index.ts`, `import { createApp } from './createApp.js'
import { getTradaApp } from '@trada/shared/appManifest'

const definition = getTradaApp(${tsString(key)})
const host = process.env.HOST?.trim() || '127.0.0.1'
const configuredPort = Number(process.env.PORT ?? definition.localPort)
if (!Number.isInteger(configuredPort) || configuredPort < 1 || configuredPort > 65_535) {
  throw new Error('PORT must be a valid TCP port')
}

createApp().listen(configuredPort, host, () => {
  console.log(${tsString(`${label} health-only API listening on `)} + \`http://\${host}:\${configuredPort}\`)
})
`],
    [`backend/apps/${key}/server/createApp.test.ts`, `import request from 'supertest'
import { describe, it } from 'vitest'

import { createApp } from './createApp.js'

describe(${tsString(`${label} health-only service`)}, () => {
  it('reports disabled runtime metadata without exposing a business API', async () => {
    await request(createApp()).get('/api/health').expect(200, {
      status: 'ok',
      app: ${tsString(key)},
      runtimeEnabled: false,
    })
    await request(createApp()).post('/api/business').expect(404)
  })
})
`],
  ])
}

async function readJsonFile(file, label) {
  let source
  try {
    source = (await readNoFollow(file)).source
  } catch (error) {
    throw new Error(`${label} is unreadable: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    return { source, value: JSON.parse(source) }
  } catch (error) {
    throw new Error(`${label} is invalid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function scaffoldEntryFromInput(input) {
  const key = validateKey(input?.key)
  const label = validateLabel(input?.label)
  const localPort = validatePort(input?.port)
  const publicBasePath = validateRoutePath(input?.publicBasePath, 'public path', true)
  const apiBasePath = validateRoutePath(input?.apiBasePath, 'API path', false)
  if (!/^\/trada\/[a-z][a-z0-9-]*\/$/.test(publicBasePath)) {
    throw new Error('public path must use the lowercase /trada/<route-key>/ form')
  }
  if (reservedPublicRoutePaths.has(publicBasePath.slice(0, -1))) {
    throw new Error(`public path is reserved by PassAuth: ${publicBasePath}`)
  }
  if (apiBasePath !== `${publicBasePath.slice(0, -1)}/api`) {
    throw new Error(`API path must be the canonical ${publicBasePath}api path`)
  }
  return {
    key,
    technicalKey: key,
    label,
    kind: 'business-app',
    lifecycle: 'active',
    runtimeEnabled: false,
    grantable: false,
    localPort,
    publicBasePath,
    apiBasePath,
    frontend: {
      workspace: `frontend/apps/${key}`,
      packageName: `@trada/${key}-web`,
      sourceRoots: ['src'],
    },
    backend: {
      workspace: `backend/apps/${key}`,
      packageName: `@trada/${key}-api`,
      sourceRoots: ['server'],
    },
  }
}

export async function planTradaAppScaffold({ root = defaultRepositoryRoot, input }) {
  const requestedRoot = path.resolve(root)
  const requestedRootStat = await lstat(requestedRoot)
  if (requestedRootStat.isSymbolicLink()) throw new Error(`Scaffold root may not be a symbolic link: ${requestedRoot}`)
  const repositoryRoot = await realpath(requestedRoot)
  const entry = scaffoldEntryFromInput(input)
  const { key } = entry

  for (const managedPath of [
    'package.json',
    manifestRelativePath,
    'trada/foundation/shared/tsconfig.json',
    'trada/design-system',
    'trada/tooling/config-presets',
    entry.frontend.workspace,
    entry.backend.workspace,
  ]) {
    const absolute = path.resolve(repositoryRoot, managedPath)
    assertInsideRoot(repositoryRoot, absolute)
    await assertNoSymlink(repositoryRoot, managedPath)
  }
  for (const workspace of [entry.frontend.workspace, entry.backend.workspace]) {
    if (await optionalLstat(path.join(repositoryRoot, workspace))) {
      throw new Error(`Scaffold target already exists: ${workspace}`)
    }
  }

  const [{ source: manifestSource, value: manifestValue }, { source: rootPackageSource, value: rootPackageValue }] = await Promise.all([
    readJsonFile(path.join(repositoryRoot, manifestRelativePath), 'App manifest'),
    readJsonFile(path.join(repositoryRoot, 'package.json'), 'Root package manifest'),
  ])
  const manifest = validateCurrentManifest(manifestValue)
  assertNoManifestCollision(manifest, entry)
  if (!isRecord(rootPackageValue) || !Array.isArray(rootPackageValue.workspaces) || !isRecord(rootPackageValue.scripts)) {
    throw new Error('Root package manifest must declare workspaces and scripts')
  }
  if (rootPackageValue.workspaces.some((workspace) => typeof workspace !== 'string' || !workspace.trim())) {
    throw new Error('Root package workspaces must contain only non-empty strings')
  }

  const nextManifest = structuredClone(manifest)
  nextManifest.apps.push(entry)
  const nextRootPackage = structuredClone(rootPackageValue)
  const workspaces = nextRootPackage.workspaces
  for (const workspace of [entry.frontend.workspace, entry.backend.workspace]) {
    if (!workspacePatternCovers(workspaces, workspace)) workspaces.push(workspace)
  }
  if (Object.hasOwn(nextRootPackage.scripts, `dev:${key}`)) {
    throw new Error(`Root package script dev:${key} already exists`)
  }
  nextRootPackage.scripts[`dev:${key}`] = `concurrently -k "npm --workspace ./${entry.backend.workspace} run dev" "npm --workspace ./${entry.frontend.workspace} run dev"`
  for (const { names, layer, commandFor } of aggregateScripts) {
    const scriptName = names.find((name) => Object.hasOwn(nextRootPackage.scripts, name)) ?? names[0]
    const workspace = layer === 'frontend' ? entry.frontend.workspace : entry.backend.workspace
    appendAggregateScript(nextRootPackage.scripts, scriptName, commandFor(workspace, scriptName))
  }

  const files = renderFiles(entry)
  const directoryIdentities = {
    root: await directoryIdentity(repositoryRoot),
    frontendApps: await directoryIdentity(repositoryRoot, 'frontend/apps'),
    backendApps: await directoryIdentity(repositoryRoot, 'backend/apps'),
    sharedSource: await directoryIdentity(repositoryRoot, 'trada/foundation/shared/src'),
  }
  return {
    root: repositoryRoot,
    entry,
    files,
    filePaths: [...files.keys()],
    manifestSource,
    rootPackageSource,
    nextManifestSource: json(nextManifest),
    nextRootPackageSource: json(nextRootPackage),
    directoryIdentities,
  }
}

async function listRegularFilesUnder(root, relativePath) {
  const files = []
  async function visit(currentRelativePath) {
    for (const entry of await readdir(path.join(root, currentRelativePath), { withFileTypes: true })) {
      const entryRelativePath = path.posix.join(currentRelativePath, entry.name)
      if (entry.isDirectory()) await visit(entryRelativePath)
      else if (entry.isFile()) files.push(entryRelativePath)
      else throw new Error(`Manifest artifact staging contains an unsupported entry: ${entryRelativePath}`)
    }
  }
  await visit(relativePath)
  return files.sort()
}

async function assertManifestArtifactStagingTreeSafe(root, label) {
  async function visit(currentRelativePath) {
    const current = currentRelativePath ? path.join(root, currentRelativePath) : root
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const entryRelativePath = currentRelativePath
        ? path.posix.join(currentRelativePath, entry.name)
        : entry.name
      if (entry.isDirectory()) await visit(entryRelativePath)
      else if (!entry.isFile()) {
        throw new Error(`Manifest artifact staging ${label} contains a symbolic link or unsupported entry: ${entryRelativePath}`)
      }
    }
  }
  await visit('')
}

async function prepareManifestArtifactPlan(plan) {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-scaffold-artifacts-'))
  const temporarySharedRoot = path.join(temporaryRoot, 'shared')
  const repositorySharedRoot = path.join(plan.root, 'trada/foundation/shared')
  const repositoryContractsRoot = path.join(plan.root, 'trada/foundation/contracts')
  const contractsStat = await optionalLstat(repositoryContractsRoot)
  if (contractsStat && (contractsStat.isSymbolicLink() || !contractsStat.isDirectory())) {
    throw new Error('Manifest artifact contracts root is not a real directory')
  }
  const hasContracts = Boolean(contractsStat?.isDirectory() && !contractsStat.isSymbolicLink())
  const temporaryContractsRoot = hasContracts ? path.join(temporaryRoot, 'contracts') : undefined
  try {
    await cp(repositorySharedRoot, temporarySharedRoot, {
      recursive: true,
      dereference: false,
      verbatimSymlinks: true,
    })
    if (hasContracts) {
      await cp(repositoryContractsRoot, temporaryContractsRoot, {
        recursive: true,
        dereference: false,
        verbatimSymlinks: true,
      })
    }
    await assertManifestArtifactStagingTreeSafe(temporarySharedRoot, 'shared copy')
    if (temporaryContractsRoot) {
      await assertManifestArtifactStagingTreeSafe(temporaryContractsRoot, 'contracts copy')
    }
    await writeFile(path.join(temporarySharedRoot, 'src/app-manifest.json'), plan.nextManifestSource)
    await regenerateAppManifestArtifacts(temporarySharedRoot, {
      contractsRoot: temporaryContractsRoot,
    })

    const stagedPaths = [
      ['trada/foundation/shared/src/appManifest.generated.ts', path.join(temporarySharedRoot, 'src/appManifest.generated.ts')],
      ...await listRegularFilesUnder(temporarySharedRoot, 'dist').then((files) => files.map((relativePath) => [
        `trada/foundation/shared/${relativePath}`,
        path.join(temporarySharedRoot, relativePath),
      ])),
    ]
    if (temporaryContractsRoot) {
      stagedPaths.push(
        ['trada/foundation/contracts/src/appManifest.generated.ts', path.join(temporaryContractsRoot, 'src/appManifest.generated.ts')],
        ...await listRegularFilesUnder(temporaryContractsRoot, 'dist').then((files) => files.map((relativePath) => [
          `trada/foundation/contracts/${relativePath}`,
          path.join(temporaryContractsRoot, relativePath),
        ])),
      )
    }

    const artifacts = []
    const parentStates = new Map()
    for (const [relativePath, stagedPath] of stagedPaths) {
      await assertNoSymlink(plan.root, relativePath)
      const parentRelativePath = relativeParent(relativePath)
      let parentState = parentStates.get(parentRelativePath)
      if (!parentState) {
        const segments = parentRelativePath.split('/').filter(Boolean)
        let existingAncestorRelativePath = ''
        let missingParentRelativePath
        for (const segment of segments) {
          const candidate = existingAncestorRelativePath
            ? `${existingAncestorRelativePath}/${segment}`
            : segment
          const candidateStat = await optionalLstat(path.join(plan.root, candidate))
          if (!candidateStat) {
            missingParentRelativePath = candidate
            break
          }
          if (candidateStat.isSymbolicLink() || !candidateStat.isDirectory()) {
            throw new Error(`Manifest artifact parent is not a real directory: ${candidate}`)
          }
          existingAncestorRelativePath = candidate
        }
        parentState = {
          parentOriginallyMissing: Boolean(missingParentRelativePath),
          parentIdentity: missingParentRelativePath
            ? null
            : await directoryIdentity(plan.root, parentRelativePath),
          missingParentRelativePath: missingParentRelativePath ?? null,
          existingAncestorRelativePath,
          existingAncestorIdentity: await directoryIdentity(plan.root, existingAncestorRelativePath),
        }
        parentStates.set(parentRelativePath, parentState)
      }
      let original
      try {
        original = await readNoFollow(path.join(plan.root, relativePath))
      } catch (error) {
        if (!error || typeof error !== 'object' || error.code !== 'ENOENT') throw error
      }
      const nextSource = await readFile(stagedPath, 'utf8')
      if (original?.source === nextSource) continue
      artifacts.push({
        relativePath,
        originalMissing: !original,
        originalSource: original?.source ?? null,
        originalDigest: original?.digest ?? null,
        nextSource,
        nextDigest: sha256(nextSource),
        parentOriginallyMissing: parentState.parentOriginallyMissing,
        parentIdentity: parentState.parentIdentity,
        missingParentRelativePath: parentState.missingParentRelativePath,
        missingParentGroup: null,
        existingAncestorRelativePath: parentState.existingAncestorRelativePath,
        existingAncestorIdentity: parentState.existingAncestorIdentity,
      })
    }
    return artifacts.sort((left, right) => left.relativePath.localeCompare(right.relativePath))
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
}

function planFromJournal(root, journal) {
  return {
    root,
    entry: journal.entry,
    files: new Map(journal.files),
    filePaths: journal.files.map(([relativePath]) => relativePath),
    manifestSource: journal.manifestSource,
    rootPackageSource: journal.rootPackageSource,
    nextManifestSource: journal.nextManifestSource,
    nextRootPackageSource: journal.nextRootPackageSource,
    manifestArtifacts: journal.manifestArtifacts,
    manifestArtifactDirectories: journal.manifestArtifactDirectories,
    directoryIdentities: journal.directoryIdentities,
  }
}

function journalFromPlan(plan, operationId) {
  return {
    schemaVersion: 1,
    generation: 0,
    operationId,
    phase: 'staged',
    nextAction: 'frontend-workspace',
    entry: plan.entry,
    requestDigest: sha256(json(plan.entry)),
    files: [...plan.files],
    manifestSource: plan.manifestSource,
    manifestDigest: sha256(plan.manifestSource),
    nextManifestSource: plan.nextManifestSource,
    nextManifestDigest: sha256(plan.nextManifestSource),
    rootPackageSource: plan.rootPackageSource,
    rootPackageDigest: sha256(plan.rootPackageSource),
    nextRootPackageSource: plan.nextRootPackageSource,
    nextRootPackageDigest: sha256(plan.nextRootPackageSource),
    manifestArtifacts: plan.manifestArtifacts,
    manifestArtifactDirectories: plan.manifestArtifactDirectories ?? [],
    directoryIdentities: plan.directoryIdentities,
  }
}

function canonicalCasArtifactDigests(journal) {
  const artifacts = (journal.manifestArtifacts ?? []).flatMap((artifact, index) => artifact.originalMissing
    ? [
        [`cas/artifact-${index}.next`, artifact.nextDigest],
        [`cas/rollback-artifact-${index}.old`, artifact.nextDigest],
      ]
    : [
        [`cas/artifact-${index}.old`, artifact.originalDigest],
        [`cas/artifact-${index}.next`, artifact.nextDigest],
        [`cas/rollback-artifact-${index}.old`, artifact.nextDigest],
        [`cas/rollback-artifact-${index}.next`, artifact.originalDigest],
      ])
  return new Map([
    ['cas/manifest.old', sha256(journal.manifestSource)],
    ['cas/manifest.next', sha256(journal.nextManifestSource)],
    ['cas/root-package.old', sha256(journal.rootPackageSource)],
    ['cas/root-package.next', sha256(journal.nextRootPackageSource)],
    ['cas/rollback-manifest.old', sha256(journal.nextManifestSource)],
    ['cas/rollback-manifest.next', sha256(journal.manifestSource)],
    ['cas/rollback-root-package.old', sha256(journal.nextRootPackageSource)],
    ['cas/rollback-root-package.next', sha256(journal.rootPackageSource)],
    ...artifacts,
  ])
}

function journalGenerationFileName(generation) {
  return `journal.${String(generation).padStart(6, '0')}.json`
}

async function persistJournal(root, transactionRelativePath, journal, hooks) {
  const relativePath = `${transactionRelativePath}/${journalGenerationFileName(journal.generation)}`
  if (journal.generation === 0) {
    await writeDurableNewFile(root, relativePath, json(journal))
  } else {
    const source = json(journal)
    const stagingRelativePath = `.codex-local/scaffold-journal-staging/${journal.operationId}-${journal.generation}-${randomBytes(6).toString('hex')}.json`
    const publishRelativePath = `.codex-local/scaffold-publish-staging/journal-${journal.operationId}-${journal.generation}-${randomBytes(6).toString('hex')}.json`
    await writeDurableNewFile(root, stagingRelativePath, source)
    await writeDurableNewFile(root, publishRelativePath, source)
    const mutation = await prepareDirectoryFdMutation({
      root,
      sourceRelativePath: publishRelativePath,
      destinationRelativePath: relativePath,
      expectedDestinationParentIdentity: journal.transactionDirectoryIdentity,
    })
    let delegated = false
    try {
      await callBoundary(hooks, 'journal:after-next-durable-before-commit', {
        root,
        transactionRelativePath,
        generation: journal.generation,
        phase: journal.phase,
        nextAction: journal.nextAction,
        stagingRelativePath,
      })
      delegated = true
      await finishDirectoryFdMutation(mutation, 'rename')
    } finally {
      if (!delegated) await closeDirectoryFdMutation(mutation).catch(() => undefined)
    }
  }
}

async function updateJournal(root, transactionRelativePath, journal, phase, nextAction, hooks) {
  journal.phase = phase
  journal.nextAction = nextAction
  journal.ownedInventory = await captureOwnedInventory(root, transactionRelativePath)
  journal.generation += 1
  await persistJournal(root, transactionRelativePath, journal, hooks)
}

async function writeStagedFiles(root, transactionRelativePath, files) {
  for (const [relativePath, source] of files) {
    await writeDurableNewFile(root, `${transactionRelativePath}/stage/${relativePath}`, source)
  }
}

async function stageMissingManifestArtifactParents(plan, bootstrapRelativePath) {
  const missingRoots = [...new Set(plan.manifestArtifacts
    .map((artifact) => artifact.missingParentRelativePath)
    .filter(Boolean))]
    .sort()
  const groups = []
  for (const [index, liveRelativePath] of missingRoots.entries()) {
    const artifacts = plan.manifestArtifacts.filter(
      (artifact) => artifact.missingParentRelativePath === liveRelativePath,
    )
    const first = artifacts[0]
    const stagedRelativePath = `cas/missing-parent-${index}`
    const retainedRelativePath = `cas/rollback-missing-parent-${index}`
    await ensureDirectory(plan.root, `${bootstrapRelativePath}/${stagedRelativePath}`)
    for (const artifact of artifacts) {
      const artifactParent = relativeParent(artifact.relativePath)
      const nestedParent = path.posix.relative(liveRelativePath, artifactParent)
      if (nestedParent.startsWith('../../../') || path.posix.isAbsolute(nestedParent)) {
        throw new Error(`Manifest artifact parent escaped its missing root: ${artifact.relativePath}`)
      }
      if (nestedParent) {
        await ensureDirectory(plan.root, `${bootstrapRelativePath}/${stagedRelativePath}/${nestedParent}`)
      }
      artifact.parentIdentity = await directoryIdentity(
        plan.root,
        nestedParent
          ? `${bootstrapRelativePath}/${stagedRelativePath}/${nestedParent}`
          : `${bootstrapRelativePath}/${stagedRelativePath}`,
      )
      artifact.missingParentGroup = index
    }
    const directoryIdentities = {}
    for (const relativeDirectory of [
      '',
      ...await listWorkspaceDirectories(plan.root, `${bootstrapRelativePath}/${stagedRelativePath}`).then(
        (directories) => directories.map((directory) =>
          path.posix.relative(`${bootstrapRelativePath}/${stagedRelativePath}`, directory)),
      ),
    ]) {
      directoryIdentities[relativeDirectory] = await directoryIdentity(
        plan.root,
        relativeDirectory
          ? `${bootstrapRelativePath}/${stagedRelativePath}/${relativeDirectory}`
          : `${bootstrapRelativePath}/${stagedRelativePath}`,
      )
    }
    groups.push({
      index,
      liveRelativePath,
      stagedRelativePath,
      retainedRelativePath,
      existingAncestorRelativePath: first.existingAncestorRelativePath,
      existingAncestorIdentity: first.existingAncestorIdentity,
      stagedIdentity: directoryIdentities[''],
      directoryIdentities,
    })
  }
  plan.manifestArtifactDirectories = groups
}

async function listWorkspaceFiles(root, workspace) {
  const files = []
  async function visit(relativeDirectory) {
    await assertNoSymlink(root, relativeDirectory)
    for (const entry of await readdir(path.join(root, relativeDirectory), { withFileTypes: true })) {
      const relativePath = path.posix.join(relativeDirectory, entry.name)
      const entryStat = await lstat(path.join(root, relativePath))
      if (entryStat.isSymbolicLink()) throw new Error(`Scaffold workspace contains a symbolic link: ${relativePath}`)
      if (entryStat.isDirectory()) await visit(relativePath)
      else if (entryStat.isFile()) files.push(relativePath)
      else throw new Error(`Scaffold workspace contains an unsupported filesystem entry: ${relativePath}`)
    }
  }
  await visit(workspace)
  return files.sort()
}

async function listWorkspaceDirectories(root, workspace) {
  const directories = []
  async function visit(relativeDirectory) {
    await assertNoSymlink(root, relativeDirectory)
    for (const entry of await readdir(path.join(root, relativeDirectory), { withFileTypes: true })) {
      const relativePath = path.posix.join(relativeDirectory, entry.name)
      const entryStat = await lstat(path.join(root, relativePath))
      if (entryStat.isSymbolicLink()) throw new Error(`Scaffold workspace contains a symbolic link: ${relativePath}`)
      if (entryStat.isDirectory()) {
        directories.push(relativePath)
        await visit(relativePath)
      } else if (!entryStat.isFile()) {
        throw new Error(`Scaffold workspace contains an unsupported filesystem entry: ${relativePath}`)
      }
    }
  }
  await visit(workspace)
  return directories.sort()
}

async function fileDigestNoFollow(file) {
  const handle = await open(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
  try {
    const [source, fileStat] = await Promise.all([handle.readFile(), handle.stat()])
    if (!fileStat.isFile()) throw new Error(`Expected a regular file: ${file}`)
    return sha256(source)
  } finally {
    await handle.close()
  }
}

async function captureOwnedInventory(root, transactionRelativePath) {
  const prefixLength = transactionRelativePath.length + 1
  const inventory = []
  for (const relativePath of await listWorkspaceFiles(root, transactionRelativePath)) {
    const ownedPath = relativePath.slice(prefixLength)
    if (journalGenerationPattern.test(ownedPath) || ownedPath === ownershipMarkerFileName) continue
    inventory.push({
      path: ownedPath,
      digest: await fileDigestNoFollow(path.join(root, relativePath)),
    })
  }
  return inventory
}

function expectedOwnedTransactionDirectories(journal) {
  const directories = new Set([
    'stage',
    'stage/frontend',
    'stage/frontend/apps',
    'stage/backend',
    'stage/backend/apps',
  ])
  for (const item of journal.ownedInventory) {
    let parent = path.posix.dirname(item.path)
    while (parent !== '.') {
      directories.add(parent)
      parent = path.posix.dirname(parent)
    }
  }
  if (journal.phase === 'rollback-ready') {
    for (const directory of journal.manifestArtifactDirectories ?? []) {
      for (const relativeDirectory of Object.keys(directory.directoryIdentities)) {
        directories.add(relativeDirectory
          ? `${directory.retainedRelativePath}/${relativeDirectory}`
          : directory.retainedRelativePath)
      }
    }
  }
  if (journal.ownedInventory.some((item) => item.path.startsWith('rollback/'))) directories.add('rollback')
  return [...directories].sort()
}

async function validateManifestArtifactDirectoryStates(root, transactionRelativePath, journal) {
  for (const directory of journal.manifestArtifactDirectories ?? []) {
    const locations = {
      staged: `${transactionRelativePath}/${directory.stagedRelativePath}`,
      live: directory.liveRelativePath,
      retained: `${transactionRelativePath}/${directory.retainedRelativePath}`,
    }
    const present = []
    for (const [location, relativePath] of Object.entries(locations)) {
      const value = await optionalLstat(path.join(root, relativePath))
      if (!value) continue
      if (value.isSymbolicLink() || !value.isDirectory()) {
        throw new Error(`Scaffold missing-parent location is not a real directory: ${relativePath}`)
      }
      present.push([location, relativePath])
    }
    if (present.length !== 1) {
      throw new Error(`Scaffold missing-parent directory has an ambiguous ownership state: ${directory.liveRelativePath}`)
    }
    const [location, relativePath] = present[0]
    const allowedLocations = journal.phase === 'rollback-ready'
      ? ['retained']
      : ['artifacts-committed', 'checks-complete'].includes(journal.phase)
        ? ['live']
        : journal.phase === 'rolling-back' || journal.phase === 'conflict'
          ? ['staged', 'live', 'retained']
          : ['staged', 'live']
    if (!allowedLocations.includes(location)) {
      throw new Error(`Scaffold missing-parent directory is in an invalid ${location} state for ${journal.phase}`)
    }
    const actualDirectories = [
      '',
      ...await listWorkspaceDirectories(root, relativePath).then((directories) => directories.map(
        (candidate) => path.posix.relative(relativePath, candidate),
      )),
    ].sort()
    const expectedDirectories = Object.keys(directory.directoryIdentities).sort()
    if (JSON.stringify(actualDirectories) !== JSON.stringify(expectedDirectories)) {
      throw new Error(`Scaffold missing-parent directory tree changed concurrently: ${directory.liveRelativePath}`)
    }
    for (const relativeDirectory of expectedDirectories) {
      const actualIdentity = await directoryIdentity(
        root,
        relativeDirectory ? `${relativePath}/${relativeDirectory}` : relativePath,
      )
      if (!identitiesEqual(actualIdentity, directory.directoryIdentities[relativeDirectory])) {
        throw new Error(`Scaffold missing-parent directory identity changed: ${directory.liveRelativePath}`)
      }
    }
    const files = await listWorkspaceFiles(root, relativePath)
    if (location !== 'live' && files.length > 0) {
      throw new Error(`Scaffold retained missing-parent directory unexpectedly contains files: ${relativePath}`)
    }
    if (location === 'live') {
      const expectedFiles = new Map(journal.manifestArtifacts
        .filter((artifact) => artifact.missingParentGroup === directory.index)
        .map((artifact) => [
          `${relativePath}/${path.posix.relative(directory.liveRelativePath, artifact.relativePath)}`,
          artifact.nextDigest,
        ]))
      for (const file of files) {
        if (expectedFiles.get(file) !== await fileDigestNoFollow(path.join(root, file))) {
          throw new Error(`Scaffold missing-parent directory contains a FOREIGN file: ${file}`)
        }
      }
    }
  }
}

async function validateOwnedTransactionDirectories(root, transactionRelativePath, journal) {
  const prefixLength = transactionRelativePath.length + 1
  const actual = (await listWorkspaceDirectories(root, transactionRelativePath))
    .map((relativePath) => relativePath.slice(prefixLength))
    .sort()
  const expected = expectedOwnedTransactionDirectories(journal)
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Scaffold transaction has an unexpected or incomplete directory inventory: ${journal.operationId}`)
  }
  const identities = new Map()
  for (const relativePath of expected) {
    identities.set(relativePath, await directoryIdentity(root, `${transactionRelativePath}/${relativePath}`))
  }
  return identities
}

async function retainAuthenticatedTransaction({
  root,
  transactionRelativePath,
  ownershipTokens,
  allowedPhases,
  hooks,
  finalBoundary,
}) {
  let journal = await validateOwnedTransaction(root, transactionRelativePath, ownershipTokens, allowedPhases)
  await validateOwnedTransactionDirectories(root, transactionRelativePath, journal)
  await callBoundary(hooks, finalBoundary, { root, transactionRelativePath })
  journal = await validateOwnedTransaction(root, transactionRelativePath, ownershipTokens, allowedPhases)
  await validateOwnedTransactionDirectories(root, transactionRelativePath, journal)
  return journal
}

async function workspaceTreeMatchesPlan(plan, actualWorkspace, plannedWorkspace) {
  const expectedEntries = [...plan.files].filter(([relativePath]) => relativePath.startsWith(`${plannedWorkspace}/`))
  const actualFiles = await listWorkspaceFiles(plan.root, actualWorkspace)
  const expectedFiles = expectedEntries
    .map(([relativePath]) => `${actualWorkspace}${relativePath.slice(plannedWorkspace.length)}`)
    .sort()
  if (JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles)) return false
  for (const [relativePath, source] of expectedEntries) {
    const actualRelativePath = `${actualWorkspace}${relativePath.slice(plannedWorkspace.length)}`
    if ((await readNoFollow(path.join(plan.root, actualRelativePath))).source !== source) return false
  }
  return true
}

async function workspaceMatchesPlan(plan, workspace) {
  return workspaceTreeMatchesPlan(plan, workspace, workspace)
}

async function ensureWorkspaceCommitted({ plan, journal, transactionRelativePath, layer, hooks }) {
  const workspace = plan.entry[layer].workspace
  const destination = path.join(plan.root, workspace)
  const stagedWorkspace = `${transactionRelativePath}/stage/${workspace}`
  const stagedAbsolute = path.join(plan.root, stagedWorkspace)
  const destinationStat = await optionalLstat(destination)
  const stagedStat = await optionalLstat(stagedAbsolute)
  if (destinationStat) {
    await assertNoSymlink(plan.root, workspace)
    if (!destinationStat.isDirectory() || !(await workspaceMatchesPlan(plan, workspace))) {
      throw new Error(`Existing ${layer} workspace does not match the pending scaffold transaction`)
    }
    if (stagedStat) throw new Error(`Pending ${layer} workspace exists in both staging and destination`)
    const committedPhase = `${layer}-committed`
    if (transactionPhaseRank[journal.phase] < transactionPhaseRank[committedPhase]) {
      await updateJournal(
        plan.root,
        transactionRelativePath,
        journal,
        committedPhase,
        layer === 'frontend' ? 'backend-workspace' : 'manifest',
        hooks,
      )
    }
    return
  }
  if (!stagedStat || !stagedStat.isDirectory()) {
    throw new Error(`Pending ${layer} workspace is missing from staging and destination`)
  }

  const parentRelative = path.posix.dirname(workspace)
  const expectedParent = layer === 'frontend'
    ? plan.directoryIdentities.frontendApps
    : plan.directoryIdentities.backendApps
  const expectedStagedWorkspace = journal.stagedDirectoryIdentities?.[layer]
  await updateJournal(plan.root, transactionRelativePath, journal, journal.phase, `${layer}-workspace`, hooks)
  await identityBoundRenameDirectory({
    root: plan.root,
    sourceRelativePath: stagedWorkspace,
    destinationRelativePath: workspace,
    expectedSourceIdentity: expectedStagedWorkspace,
    expectedDestinationParentIdentity: expectedParent,
    async beforeMutation() {
      await callBoundary(hooks, `${layer}-workspace:before-rename`, { root: plan.root, workspace })
      await assertStableDirectory(plan.root, parentRelative, expectedParent)
      await assertStableDirectory(plan.root, stagedWorkspace, expectedStagedWorkspace)
      if (!(await workspaceTreeMatchesPlan(plan, stagedWorkspace, workspace))) {
        throw new Error(`Pending ${layer} workspace failed staged-content verification`)
      }
      if (await optionalLstat(destination)) throw new Error(`Scaffold target appeared concurrently: ${workspace}`)
    },
  })
  await assertStableDirectory(plan.root, parentRelative, expectedParent)
  if (!(await workspaceMatchesPlan(plan, workspace))) throw new Error(`Committed ${layer} workspace failed verification`)
  await callBoundary(hooks, `${layer}-workspace:after-rename-before-journal`, { root: plan.root, workspace })
  await updateJournal(plan.root, transactionRelativePath, journal, `${layer}-committed`, layer === 'frontend' ? 'backend-workspace' : 'manifest', hooks)
  await callBoundary(hooks, `${layer}-workspace:committed`, { root: plan.root, workspace })
}

async function commitJsonFile({
  plan,
  journal,
  transactionRelativePath,
  relativePath,
  originalSource,
  nextSource,
  parentIdentity,
  boundaryName,
  nextPhase,
  nextAction,
  hooks,
}) {
  const status = await currentSourceStatus(path.join(plan.root, relativePath), originalSource, nextSource)
  if (status === 'concurrent') throw new Error(`${relativePath} contains a concurrent edit; transaction preserved`)
  if (status === 'original' || status === 'missing') {
    await compareAndSwapFile({
      root: plan.root,
      transactionRelativePath,
      journal,
      relativePath,
      expectedSource: originalSource,
      nextSource,
      parentIdentity,
      boundaryName,
      hooks,
    })
  }
  if (transactionPhaseRank[journal.phase] < transactionPhaseRank[nextPhase]) {
    await updateJournal(plan.root, transactionRelativePath, journal, nextPhase, nextAction, hooks)
    await callBoundary(hooks, `${boundaryName}:committed`, { root: plan.root, relativePath })
  }
}

function verificationFromJournal(journal) {
  const verification = journal.verification
  if (
    !isRecord(verification) ||
    verification.verified !== true ||
    verification.architectureVerified !== true ||
    verification.verificationLevel !== 'workspace' ||
    !isRecord(verification.workspaceVerification) ||
    verification.workspaceVerification.status !== 'passed'
  ) {
    throw new Error('Scaffold checks-complete journal is missing its successful workspace verification')
  }
  return verification
}

async function cleanupVerifiedTransaction(root, transactionRelativePath, journal, hooks, ownershipTokens, verification) {
  journal.verification = verification
  if (journal.phase !== 'checks-complete') {
    await updateJournal(root, transactionRelativePath, journal, 'checks-complete', 'cleanup', hooks)
  }
  await callBoundary(hooks, 'transaction:checks-complete', { root, transactionRelativePath, verification })
  journal = await validateOwnedTransaction(root, transactionRelativePath, ownershipTokens, ['checks-complete'])
  const completedRelativePath = `${transactionRootRelativePath}/.completed-${journal.operationId}`
  const transactionRootIdentity = await assertStableDirectory(root, transactionRootRelativePath)
  if (await optionalLstat(path.join(root, completedRelativePath))) {
    throw new Error(`Completed scaffold transaction marker already exists: ${journal.operationId}`)
  }
  await assertStableDirectory(root, transactionRelativePath, journal.transactionDirectoryIdentity)
  await identityBoundRenameDirectory({
    root,
    sourceRelativePath: transactionRelativePath,
    destinationRelativePath: completedRelativePath,
    expectedSourceIdentity: journal.transactionDirectoryIdentity,
    expectedSourceParentIdentity: transactionRootIdentity,
    expectedDestinationParentIdentity: transactionRootIdentity,
  })
  await callBoundary(hooks, 'transaction:cleanup-committed', { root, transactionRelativePath: completedRelativePath, verification })
  await retainAuthenticatedTransaction({
    root,
    transactionRelativePath: completedRelativePath,
    ownershipTokens,
    allowedPhases: ['checks-complete'],
    hooks,
    finalBoundary: 'transaction:after-final-validate-before-retain',
  })
}

async function ensureManifestArtifactDirectoryCommitted(plan, journal, transactionRelativePath, directory, hooks) {
  const stagedRelativePath = `${transactionRelativePath}/${directory.stagedRelativePath}`
  const liveRelativePath = directory.liveRelativePath
  const [stagedStat, liveStat] = await Promise.all([
    optionalLstat(path.join(plan.root, stagedRelativePath)),
    optionalLstat(path.join(plan.root, liveRelativePath)),
  ])
  if (liveStat) {
    if (stagedStat || liveStat.isSymbolicLink() || !liveStat.isDirectory()) {
      throw new Error(`Manifest artifact parent appeared concurrently: ${liveRelativePath}`)
    }
    await assertStableDirectory(plan.root, liveRelativePath, directory.stagedIdentity)
    return
  }
  if (!stagedStat || stagedStat.isSymbolicLink() || !stagedStat.isDirectory()) {
    throw new Error(`Staged manifest artifact parent is missing or unsafe: ${stagedRelativePath}`)
  }
  await assertStableDirectory(plan.root, stagedRelativePath, directory.stagedIdentity)
  await assertStableDirectory(
    plan.root,
    directory.existingAncestorRelativePath,
    directory.existingAncestorIdentity,
  )
  const sourceParentRelativePath = relativeParent(stagedRelativePath)
  const sourceParentIdentity = await directoryIdentity(plan.root, sourceParentRelativePath)
  await identityBoundRenameDirectory({
    root: plan.root,
    sourceRelativePath: stagedRelativePath,
    destinationRelativePath: liveRelativePath,
    expectedSourceIdentity: directory.stagedIdentity,
    expectedSourceParentIdentity: sourceParentIdentity,
    expectedDestinationParentIdentity: directory.existingAncestorIdentity,
  })
  await callBoundary(hooks, `manifest-parent-${directory.index}:after-rename-before-journal`, {
    root: plan.root,
    relativePath: liveRelativePath,
  })
  await updateJournal(plan.root, transactionRelativePath, journal, journal.phase, journal.nextAction, hooks)
}

async function retainMissingManifestArtifactDirectory(plan, journal, transactionRelativePath, directory, hooks) {
  const stagedRelativePath = `${transactionRelativePath}/${directory.stagedRelativePath}`
  const liveRelativePath = directory.liveRelativePath
  const retainedRelativePath = `${transactionRelativePath}/${directory.retainedRelativePath}`
  const [stagedStat, liveStat, retainedStat] = await Promise.all([
    optionalLstat(path.join(plan.root, stagedRelativePath)),
    optionalLstat(path.join(plan.root, liveRelativePath)),
    optionalLstat(path.join(plan.root, retainedRelativePath)),
  ])
  if (retainedStat) {
    if (stagedStat || liveStat || retainedStat.isSymbolicLink() || !retainedStat.isDirectory()) {
      throw new Error(`Retained manifest artifact parent has an ambiguous state: ${directory.liveRelativePath}`)
    }
    await assertStableDirectory(plan.root, retainedRelativePath, directory.stagedIdentity)
    return
  }
  const sourceRelativePath = liveStat ? liveRelativePath : stagedRelativePath
  const sourceStat = liveStat ?? stagedStat
  if (!sourceStat || (stagedStat && liveStat) || sourceStat.isSymbolicLink() || !sourceStat.isDirectory()) {
    throw new Error(`Manifest artifact parent cannot be safely retained: ${directory.liveRelativePath}`)
  }
  if ((await listWorkspaceFiles(plan.root, sourceRelativePath)).length > 0) {
    throw new Error(`Manifest artifact parent contains FOREIGN or unretired files: ${directory.liveRelativePath}`)
  }
  await assertStableDirectory(plan.root, sourceRelativePath, directory.stagedIdentity)
  const sourceParentRelativePath = relativeParent(sourceRelativePath)
  const destinationParentRelativePath = relativeParent(retainedRelativePath)
  const [sourceParentIdentity, destinationParentIdentity] = await Promise.all([
    directoryIdentity(plan.root, sourceParentRelativePath),
    directoryIdentity(plan.root, destinationParentRelativePath),
  ])
  await identityBoundRenameDirectory({
    root: plan.root,
    sourceRelativePath,
    destinationRelativePath: retainedRelativePath,
    expectedSourceIdentity: directory.stagedIdentity,
    expectedSourceParentIdentity: sourceParentIdentity,
    expectedDestinationParentIdentity: destinationParentIdentity,
  })
  await callBoundary(hooks, `rollback-manifest-parent-${directory.index}:after-rename-before-journal`, {
    root: plan.root,
    relativePath: directory.liveRelativePath,
  })
  await updateJournal(plan.root, transactionRelativePath, journal, journal.phase, journal.nextAction, hooks)
}

async function finishTransaction(root, transactionRelativePath, journal, hooks, ownershipTokens) {
  journal = await validateOwnedTransaction(
    root,
    transactionRelativePath,
    ownershipTokens,
    Object.keys(transactionPhaseRank),
  )
  const plan = planFromJournal(root, journal)
  if (journal.phase === 'checks-complete') {
    const verification = verificationFromJournal(journal)
    await cleanupVerifiedTransaction(root, transactionRelativePath, journal, hooks, ownershipTokens, verification)
    return { mode: 'recovered', entry: plan.entry, files: plan.filePaths, ...verification }
  }
  await assertStableDirectory(root, '', plan.directoryIdentities.root)
  await ensureWorkspaceCommitted({ plan, journal, transactionRelativePath, layer: 'frontend', hooks })
  await ensureWorkspaceCommitted({ plan, journal, transactionRelativePath, layer: 'backend', hooks })
  await commitJsonFile({
    plan,
    journal,
    transactionRelativePath,
    relativePath: manifestRelativePath,
    originalSource: plan.manifestSource,
    nextSource: plan.nextManifestSource,
    parentIdentity: plan.directoryIdentities.sharedSource,
    boundaryName: 'manifest',
    nextPhase: 'manifest-committed',
    nextAction: 'root-package',
    hooks,
  })
  await commitJsonFile({
    plan,
    journal,
    transactionRelativePath,
    relativePath: 'package.json',
    originalSource: plan.rootPackageSource,
    nextSource: plan.nextRootPackageSource,
    parentIdentity: plan.directoryIdentities.root,
    boundaryName: 'root-package',
    nextPhase: 'root-package-committed',
    nextAction: 'manifest-artifacts',
    hooks,
  })

  if (transactionPhaseRank[journal.phase] < transactionPhaseRank['artifacts-committed']) {
    await updateJournal(root, transactionRelativePath, journal, journal.phase, 'manifest-artifacts', hooks)
    await callBoundary(hooks, 'manifest-artifacts:before-regenerate', { root })
    for (const directory of plan.manifestArtifactDirectories) {
      await ensureManifestArtifactDirectoryCommitted(plan, journal, transactionRelativePath, directory, hooks)
    }
    for (const [index, artifact] of plan.manifestArtifacts.entries()) {
      const status = await currentSourceStatus(
        path.join(root, artifact.relativePath),
        artifact.originalMissing ? undefined : artifact.originalSource,
        artifact.nextSource,
      )
      if (status === 'concurrent') {
        throw new Error(`${artifact.relativePath} contains a concurrent edit; manifest artifact transaction preserved`)
      }
      if (status === 'original' || status === 'missing') {
        await compareAndSwapFile({
          root,
          transactionRelativePath,
          journal,
          relativePath: artifact.relativePath,
          expectedSource: artifact.originalMissing ? undefined : artifact.originalSource,
          nextSource: artifact.nextSource,
          parentIdentity: artifact.parentIdentity,
          boundaryName: `artifact-${index}`,
          hooks,
        })
      }
    }
    await updateJournal(root, transactionRelativePath, journal, 'artifacts-committed', 'verify', hooks)
    await callBoundary(hooks, 'manifest-artifacts:committed', { root })
  }
  await callBoundary(hooks, 'transaction:before-verify', { root, transactionRelativePath })
  const verification = await verifyGeneratedScaffold(plan, transactionRelativePath, hooks)
  await cleanupVerifiedTransaction(root, transactionRelativePath, journal, hooks, ownershipTokens, verification)
  return { mode: 'recovered', entry: plan.entry, files: plan.filePaths, ...verification }
}

async function quarantineWorkspace(plan, transactionRelativePath, layer, hooks) {
  const workspace = plan.entry[layer].workspace
  const target = path.join(plan.root, workspace)
  const rollbackTarget = `${transactionRelativePath}/rollback/${layer}`
  const rollbackStat = await optionalLstat(path.join(plan.root, rollbackTarget))
  if (!(await optionalLstat(target))) {
    if (rollbackStat && !(await workspaceTreeMatchesPlan(plan, rollbackTarget, workspace))) {
      throw new Error(`Rollback quarantine contains changed ${layer} workspace content`)
    }
    return
  }
  if (!(await workspaceMatchesPlan(plan, workspace))) {
    throw new Error(`${workspace} changed concurrently; refusing rollback deletion`)
  }
  if (rollbackStat) throw new Error(`Rollback quarantine target already exists: ${layer}`)
  const parentRelative = path.posix.dirname(workspace)
  const parentIdentity = layer === 'frontend'
    ? plan.directoryIdentities.frontendApps
    : plan.directoryIdentities.backendApps
  await ensureDirectory(plan.root, `${transactionRelativePath}/rollback`)
  const rollbackIdentity = await directoryIdentity(plan.root, `${transactionRelativePath}/rollback`)
  const workspaceIdentity = await directoryIdentity(plan.root, workspace)
  await assertStableDirectory(plan.root, parentRelative, parentIdentity)
  await assertStableDirectory(plan.root, `${transactionRelativePath}/rollback`, rollbackIdentity)
  if (await optionalLstat(path.join(plan.root, rollbackTarget))) {
    throw new Error(`Rollback quarantine target already exists: ${layer}`)
  }
  await identityBoundRenameDirectory({
    root: plan.root,
    sourceRelativePath: workspace,
    destinationRelativePath: rollbackTarget,
    expectedSourceIdentity: workspaceIdentity,
    expectedSourceParentIdentity: parentIdentity,
    expectedDestinationParentIdentity: rollbackIdentity,
  })
  await callBoundary(hooks, `rollback-${layer}:after-rename-before-journal`, { root: plan.root, workspace })
}

async function rollbackTransaction(root, transactionRelativePath, journal, hooks, ownershipTokens) {
  journal = await validateOwnedTransaction(
    root,
    transactionRelativePath,
    ownershipTokens,
    [...Object.keys(transactionPhaseRank), 'rolling-back'],
  )
  const plan = planFromJournal(root, journal)
  if (journal.phase !== 'rolling-back') {
    await updateJournal(root, transactionRelativePath, journal, 'rolling-back', 'restore-managed-files', hooks)
  }
  const rootStatus = await currentSourceStatus(path.join(root, 'package.json'), plan.rootPackageSource, plan.nextRootPackageSource)
  const manifestStatus = await currentSourceStatus(path.join(root, manifestRelativePath), plan.manifestSource, plan.nextManifestSource)
  const artifactStatuses = await Promise.all(plan.manifestArtifacts.map((artifact) => currentSourceStatus(
    path.join(root, artifact.relativePath),
    artifact.originalMissing ? undefined : artifact.originalSource,
    artifact.nextSource,
  )))
  if (rootStatus === 'concurrent' || manifestStatus === 'concurrent' || artifactStatuses.includes('concurrent')) {
    await updateJournal(root, transactionRelativePath, journal, 'conflict', 'manual-recovery', hooks)
    throw new Error('Scaffold rollback stopped because a managed package, manifest, or generated artifact contains concurrent edits; journal and workspaces were preserved')
  }
  for (let index = plan.manifestArtifacts.length - 1; index >= 0; index -= 1) {
    const artifact = plan.manifestArtifacts[index]
    if (artifact.originalMissing && artifactStatuses[index] === 'next') {
      await retireCreatedFile({
        root,
        transactionRelativePath,
        journal,
        relativePath: artifact.relativePath,
        expectedSource: artifact.nextSource,
        parentIdentity: artifact.parentIdentity,
        boundaryName: `rollback-artifact-${index}`,
        hooks,
      })
    } else if (!artifact.originalMissing && (artifactStatuses[index] === 'next' || artifactStatuses[index] === 'missing')) {
      await compareAndSwapFile({
        root,
        transactionRelativePath,
        journal,
        relativePath: artifact.relativePath,
        expectedSource: artifact.nextSource,
        nextSource: artifact.originalSource,
        parentIdentity: artifact.parentIdentity,
        boundaryName: `rollback-artifact-${index}`,
        hooks,
      })
    }
  }
  for (const directory of [...plan.manifestArtifactDirectories].reverse()) {
    await retainMissingManifestArtifactDirectory(plan, journal, transactionRelativePath, directory, hooks)
  }
  if (rootStatus === 'next' || rootStatus === 'missing') {
    await compareAndSwapFile({
      root,
      transactionRelativePath,
      journal,
      relativePath: 'package.json',
      expectedSource: plan.nextRootPackageSource,
      nextSource: plan.rootPackageSource,
      parentIdentity: plan.directoryIdentities.root,
      boundaryName: 'rollback-root-package',
      hooks,
    })
  }
  if (manifestStatus === 'next' || manifestStatus === 'missing') {
    await compareAndSwapFile({
      root,
      transactionRelativePath,
      journal,
      relativePath: manifestRelativePath,
      expectedSource: plan.nextManifestSource,
      nextSource: plan.manifestSource,
      parentIdentity: plan.directoryIdentities.sharedSource,
      boundaryName: 'rollback-manifest',
      hooks,
    })
  }
  const rollbackActions = ['restore-managed-files', 'quarantine-frontend', 'quarantine-backend', 'finalize-rollback']
  if (rollbackActions.indexOf(journal.nextAction) < rollbackActions.indexOf('quarantine-frontend')) {
    await updateJournal(root, transactionRelativePath, journal, 'rolling-back', 'quarantine-frontend', hooks)
  }
  await quarantineWorkspace(plan, transactionRelativePath, 'frontend', hooks)
  if (rollbackActions.indexOf(journal.nextAction) < rollbackActions.indexOf('quarantine-backend')) {
    await updateJournal(root, transactionRelativePath, journal, 'rolling-back', 'quarantine-backend', hooks)
  }
  await quarantineWorkspace(plan, transactionRelativePath, 'backend', hooks)
  if (rollbackActions.indexOf(journal.nextAction) < rollbackActions.indexOf('finalize-rollback')) {
    await updateJournal(root, transactionRelativePath, journal, 'rolling-back', 'finalize-rollback', hooks)
  }
  await updateJournal(root, transactionRelativePath, journal, 'rollback-ready', 'cleanup', hooks)
  await callBoundary(hooks, 'rollback:before-cleanup', { root, transactionRelativePath })
  const rolledBackRelativePath = `${transactionRootRelativePath}/.rolled-back-${journal.operationId}`
  if (await optionalLstat(path.join(root, rolledBackRelativePath))) {
    throw new Error(`Rolled-back scaffold transaction marker already exists: ${journal.operationId}`)
  }
  const transactionRootIdentity = await directoryIdentity(root, transactionRootRelativePath)
  await identityBoundRenameDirectory({
    root,
    sourceRelativePath: transactionRelativePath,
    destinationRelativePath: rolledBackRelativePath,
    expectedSourceIdentity: journal.transactionDirectoryIdentity,
    expectedSourceParentIdentity: transactionRootIdentity,
    expectedDestinationParentIdentity: transactionRootIdentity,
  })
  await retainAuthenticatedTransaction({
    root,
    transactionRelativePath: rolledBackRelativePath,
    ownershipTokens,
    allowedPhases: ['rollback-ready'],
    hooks,
    finalBoundary: 'rollback:after-final-validate-before-retain',
  })
}

function validateJournalContents(journal, transactionRelativePath, expectedOperationId = path.posix.basename(transactionRelativePath)) {
  if (!isRecord(journal) || journal.schemaVersion !== 1 || !Array.isArray(journal.files) || !isRecord(journal.entry)) {
    throw new Error(`Invalid scaffold transaction journal: ${transactionRelativePath}`)
  }
  const operationId = expectedOperationId
  if (!Number.isInteger(journal.generation) || journal.generation < 0 || journal.generation > 999_999) {
    throw new Error(`Scaffold transaction journal has an invalid generation: ${transactionRelativePath}`)
  }
  if (journal.operationId !== operationId || !/^[a-z][a-z0-9-]*-\d+-[a-f0-9]{12}$/.test(operationId)) {
    throw new Error(`Scaffold transaction journal has an invalid operation identity: ${transactionRelativePath}`)
  }
  for (const [sourceField, digestField] of [
    ['manifestSource', 'manifestDigest'],
    ['nextManifestSource', 'nextManifestDigest'],
    ['rootPackageSource', 'rootPackageDigest'],
    ['nextRootPackageSource', 'nextRootPackageDigest'],
  ]) {
    if (typeof journal[sourceField] !== 'string' || journal[digestField] !== sha256(journal[sourceField])) {
      throw new Error(`Scaffold transaction journal failed its ${sourceField} integrity check`)
    }
  }
  if (!Array.isArray(journal.manifestArtifacts)) {
    throw new Error('Scaffold transaction journal is missing its manifest artifact inventory')
  }
  const manifestArtifactPaths = new Set()
  for (const artifact of journal.manifestArtifacts) {
    if (
      !isRecord(artifact) ||
      typeof artifact.relativePath !== 'string' ||
      !/^trada\/foundation\/(shared|contracts)\/(src\/appManifest\.generated\.ts|dist\/[A-Za-z0-9._/-]+)$/.test(artifact.relativePath) ||
      artifact.relativePath.split('/').some((segment) => segment === '' || segment === '.' || segment === '..') ||
      manifestArtifactPaths.has(artifact.relativePath) ||
      typeof artifact.originalMissing !== 'boolean' ||
      (artifact.originalMissing
        ? artifact.originalSource !== null || artifact.originalDigest !== null
        : typeof artifact.originalSource !== 'string' || artifact.originalDigest !== sha256(artifact.originalSource)) ||
      typeof artifact.nextSource !== 'string' ||
      artifact.nextDigest !== sha256(artifact.nextSource) ||
      typeof artifact.parentOriginallyMissing !== 'boolean' ||
      typeof artifact.existingAncestorRelativePath !== 'string' ||
      artifact.existingAncestorRelativePath.split('/').some((segment) => segment === '.' || segment === '..') ||
      !artifact.existingAncestorIdentity ||
      typeof artifact.existingAncestorIdentity.dev !== 'string' ||
      typeof artifact.existingAncestorIdentity.ino !== 'string' ||
      (artifact.parentOriginallyMissing
        ? !artifact.originalMissing ||
          typeof artifact.missingParentRelativePath !== 'string' ||
          !artifact.missingParentRelativePath ||
          !Number.isInteger(artifact.missingParentGroup) ||
          artifact.missingParentGroup < 0
        : artifact.missingParentRelativePath !== null || artifact.missingParentGroup !== null) ||
      !artifact.parentIdentity ||
      typeof artifact.parentIdentity.dev !== 'string' ||
      typeof artifact.parentIdentity.ino !== 'string'
    ) {
      throw new Error('Scaffold transaction journal contains an invalid manifest artifact inventory')
    }
    manifestArtifactPaths.add(artifact.relativePath)
  }
  if (!Array.isArray(journal.manifestArtifactDirectories)) {
    throw new Error('Scaffold transaction journal is missing its manifest artifact parent inventory')
  }
  for (const [index, directory] of journal.manifestArtifactDirectories.entries()) {
    if (
      !isRecord(directory) ||
      directory.index !== index ||
      typeof directory.liveRelativePath !== 'string' ||
      !/^trada\/foundation\/(shared|contracts)\/[A-Za-z0-9._/-]+$/.test(directory.liveRelativePath) ||
      directory.liveRelativePath.split('/').some((segment) => !segment || segment === '.' || segment === '..') ||
      directory.stagedRelativePath !== `cas/missing-parent-${index}` ||
      directory.retainedRelativePath !== `cas/rollback-missing-parent-${index}` ||
      typeof directory.existingAncestorRelativePath !== 'string' ||
      !directory.existingAncestorIdentity ||
      typeof directory.existingAncestorIdentity.dev !== 'string' ||
      typeof directory.existingAncestorIdentity.ino !== 'string' ||
      !directory.stagedIdentity ||
      typeof directory.stagedIdentity.dev !== 'string' ||
      typeof directory.stagedIdentity.ino !== 'string' ||
      !isRecord(directory.directoryIdentities) ||
      !identitiesEqual(directory.directoryIdentities[''], directory.stagedIdentity)
    ) {
      throw new Error('Scaffold transaction journal contains an invalid missing manifest parent inventory')
    }
    for (const [relativeDirectory, identity] of Object.entries(directory.directoryIdentities)) {
      if (
        (relativeDirectory && relativeDirectory.split('/').some((segment) => !segment || segment === '.' || segment === '..')) ||
        !isRecord(identity) ||
        typeof identity.dev !== 'string' ||
        typeof identity.ino !== 'string'
      ) {
        throw new Error('Scaffold transaction journal contains invalid missing manifest parent identities')
      }
    }
    const groupedArtifacts = journal.manifestArtifacts.filter((artifact) => artifact.missingParentGroup === index)
    if (
      groupedArtifacts.length === 0 ||
      groupedArtifacts.some((artifact) => artifact.missingParentRelativePath !== directory.liveRelativePath)
    ) {
      throw new Error('Scaffold transaction journal missing-parent groups do not match their artifacts')
    }
  }
  if (journal.manifestArtifacts.some(
    (artifact) => artifact.parentOriginallyMissing &&
      !journal.manifestArtifactDirectories[artifact.missingParentGroup],
  )) {
    throw new Error('Scaffold transaction journal references an unknown missing manifest parent group')
  }

  const entry = journal.entry
  validateCurrentManifest({ schemaVersion: 1, apps: [entry] })
  validateLabel(entry.label)
  if (
    entry.technicalKey !== entry.key ||
    entry.kind !== 'business-app' ||
    entry.lifecycle !== 'active' ||
    entry.runtimeEnabled !== false ||
    entry.grantable !== false ||
    entry.frontend.workspace !== `frontend/apps/${entry.key}` ||
    entry.frontend.packageName !== `@trada/${entry.key}-web` ||
    JSON.stringify(entry.frontend.sourceRoots) !== '["src"]' ||
    entry.backend.workspace !== `backend/apps/${entry.key}` ||
    entry.backend.packageName !== `@trada/${entry.key}-api` ||
    JSON.stringify(entry.backend.sourceRoots) !== '["server"]'
  ) {
    throw new Error('Scaffold transaction journal contains a non-canonical generated App entry')
  }
  if (journal.requestDigest !== sha256(json(entry))) {
    throw new Error('Scaffold transaction journal request digest does not match its App entry')
  }

  const expectedFiles = renderFiles(entry)
  if (journal.files.length !== expectedFiles.size) {
    throw new Error('Scaffold transaction journal contains an unexpected generated-file list')
  }
  const seenFiles = new Set()
  for (const file of journal.files) {
    if (!Array.isArray(file) || file.length !== 2 || typeof file[0] !== 'string' || typeof file[1] !== 'string') {
      throw new Error('Scaffold transaction journal contains an invalid generated-file entry')
    }
    const [relativePath, source] = file
    if (seenFiles.has(relativePath) || expectedFiles.get(relativePath) !== source) {
      throw new Error(`Scaffold transaction journal contains unexpected generated content: ${relativePath}`)
    }
    seenFiles.add(relativePath)
  }
  for (const identityName of ['root', 'frontendApps', 'backendApps', 'sharedSource']) {
    const identity = journal.directoryIdentities?.[identityName]
    if (!identity || typeof identity.dev !== 'string' || typeof identity.ino !== 'string') {
      throw new Error(`Scaffold transaction journal is missing directory identity: ${identityName}`)
    }
  }
  for (const layer of ['frontend', 'backend']) {
    const identity = journal.stagedDirectoryIdentities?.[layer]
    if (!identity || typeof identity.dev !== 'string' || typeof identity.ino !== 'string') {
      throw new Error(`Scaffold transaction journal is missing staged directory identity: ${layer}`)
    }
  }
  if (typeof journal.ownershipMarkerDigest !== 'string' || !/^[a-f0-9]{64}$/.test(journal.ownershipMarkerDigest)) {
    throw new Error('Scaffold transaction journal is missing its ownership marker digest')
  }
  const transactionIdentity = journal.transactionDirectoryIdentity
  if (!transactionIdentity || typeof transactionIdentity.dev !== 'string' || typeof transactionIdentity.ino !== 'string') {
    throw new Error('Scaffold transaction journal is missing its transaction directory identity')
  }
  const phaseActions = {
    staged: ['frontend-workspace'],
    'frontend-committed': ['backend-workspace'],
    'backend-committed': ['manifest'],
    'manifest-committed': ['root-package'],
    'root-package-committed': ['manifest-artifacts'],
    'artifacts-committed': ['verify'],
    'checks-complete': ['cleanup'],
    conflict: ['manual-recovery'],
    'rolling-back': ['restore-managed-files', 'quarantine-frontend', 'quarantine-backend', 'finalize-rollback'],
    'rollback-ready': ['cleanup'],
  }
  if (!phaseActions[journal.phase]?.includes(journal.nextAction)) {
    throw new Error(`Scaffold transaction journal has an invalid phase/action pair: ${journal.phase}/${journal.nextAction}`)
  }
  if (!Array.isArray(journal.ownedInventory)) {
    throw new Error('Scaffold transaction journal is missing its owned file inventory')
  }
  const inventoryPaths = new Set()
  for (const item of journal.ownedInventory) {
    if (
      !isRecord(item) ||
      typeof item.path !== 'string' ||
      !item.path ||
      item.path.startsWith('/') ||
      item.path.includes('\\') ||
      item.path.split('/').some((segment) => segment === '' || segment === '.' || segment === '..') ||
      journalGenerationPattern.test(item.path) ||
      item.path === ownershipMarkerFileName ||
      typeof item.digest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(item.digest) ||
      inventoryPaths.has(item.path)
    ) {
      throw new Error('Scaffold transaction journal contains an invalid owned file inventory')
    }
    inventoryPaths.add(item.path)
  }

  const layerInventory = (layer, location) => {
    if (location === 'absent') return []
    const workspace = entry[layer].workspace
    return [...expectedFiles]
      .filter(([relativePath]) => relativePath.startsWith(`${workspace}/`))
      .map(([relativePath, source]) => ({
        path: location === 'stage'
          ? `stage/${relativePath}`
          : `rollback/${layer}${relativePath.slice(workspace.length)}`,
        digest: sha256(source),
      }))
  }
  const canonicalInventory = (frontend, backend) => [
    ...layerInventory('frontend', frontend),
    ...layerInventory('backend', backend),
  ].sort((left, right) => left.path.localeCompare(right.path))
  const canonicalCandidates = {
    staged: [canonicalInventory('stage', 'stage')],
    'frontend-committed': [canonicalInventory('absent', 'stage')],
    'backend-committed': [canonicalInventory('absent', 'absent')],
    'manifest-committed': [canonicalInventory('absent', 'absent')],
    'root-package-committed': [canonicalInventory('absent', 'absent')],
    'artifacts-committed': [canonicalInventory('absent', 'absent')],
    'checks-complete': [canonicalInventory('absent', 'absent')],
    conflict: [
      canonicalInventory('stage', 'stage'),
      canonicalInventory('absent', 'stage'),
      canonicalInventory('absent', 'absent'),
    ],
    'rolling-back': [
      canonicalInventory('stage', 'stage'),
      canonicalInventory('absent', 'stage'),
      canonicalInventory('absent', 'absent'),
      canonicalInventory('rollback', 'stage'),
      canonicalInventory('rollback', 'absent'),
      canonicalInventory('rollback', 'rollback'),
    ],
    'rollback-ready': [
      canonicalInventory('stage', 'stage'),
      canonicalInventory('rollback', 'stage'),
      canonicalInventory('rollback', 'rollback'),
    ],
  }[journal.phase]
  const allowedCasArtifacts = canonicalCasArtifactDigests(journal)
  const casInventory = journal.ownedInventory.filter((item) => item.path.startsWith('cas/'))
  if (casInventory.some((item) => allowedCasArtifacts.get(item.path) !== item.digest)) {
    throw new Error('Scaffold transaction journal contains a non-canonical CAS artifact')
  }
  const actualInventory = journal.ownedInventory
    .filter((item) => !item.path.startsWith('cas/'))
    .sort((left, right) => left.path.localeCompare(right.path))
  if (!canonicalCandidates?.some((candidate) => JSON.stringify(candidate) === JSON.stringify(actualInventory))) {
    throw new Error(`Scaffold transaction journal has a non-canonical ${journal.phase} file inventory`)
  }
}

function journalsShareImmutableTransaction(left, right) {
  return [
    'operationId',
    'entry',
    'requestDigest',
    'files',
    'manifestSource',
    'manifestDigest',
    'nextManifestSource',
    'nextManifestDigest',
    'rootPackageSource',
    'rootPackageDigest',
    'nextRootPackageSource',
    'nextRootPackageDigest',
    'manifestArtifacts',
    'manifestArtifactDirectories',
    'directoryIdentities',
    'stagedDirectoryIdentities',
    'ownershipMarkerDigest',
    'transactionDirectoryIdentity',
  ].every((field) => JSON.stringify(left[field]) === JSON.stringify(right[field]))
}

function isDurableJournalSuccessor(current, next) {
  if (next.generation !== current.generation + 1) return false
  if (!journalsShareImmutableTransaction(current, next)) return false
  if (current.phase === next.phase) {
    if (current.phase !== 'rolling-back') return current.nextAction === next.nextAction
    const rollbackActions = ['restore-managed-files', 'quarantine-frontend', 'quarantine-backend', 'finalize-rollback']
    const currentAction = rollbackActions.indexOf(current.nextAction)
    const nextAction = rollbackActions.indexOf(next.nextAction)
    return currentAction >= 0 && (nextAction === currentAction || nextAction === currentAction + 1)
  }
  if (next.phase === 'rolling-back' || next.phase === 'conflict') {
    return current.phase === 'rolling-back' || Object.hasOwn(transactionPhaseRank, current.phase)
  }
  if (current.phase === 'rolling-back' && next.phase === 'rollback-ready') return true
  const currentRank = transactionPhaseRank[current.phase]
  const nextRank = transactionPhaseRank[next.phase]
  return Number.isInteger(currentRank) && nextRank === currentRank + 1
}

async function readJournal(root, transactionRelativePath, expectedOperationId) {
  const entries = await readdir(path.join(root, transactionRelativePath), { withFileTypes: true })
  const generations = entries
    .filter((entry) => entry.isFile() && journalGenerationPattern.test(entry.name))
    .map((entry) => ({
      name: entry.name,
      generation: Number(journalGenerationPattern.exec(entry.name)[1]),
    }))
    .sort((left, right) => left.generation - right.generation)
  if (generations.length === 0) {
    throw new Error(`Scaffold transaction has no durable journal generations: ${transactionRelativePath}`)
  }

  let journal
  for (let index = 0; index < generations.length; index += 1) {
    const generation = generations[index]
    if (generation.generation !== index) {
      throw new Error(`Scaffold transaction journal generations are not contiguous: ${transactionRelativePath}`)
    }
    const durable = await readNoFollow(path.join(root, transactionRelativePath, generation.name))
    const candidate = JSON.parse(durable.source)
    validateJournalContents(candidate, transactionRelativePath, expectedOperationId)
    if (candidate.generation !== generation.generation || durable.source !== json(candidate)) {
      throw new Error(`Scaffold transaction journal generation is not canonical: ${generation.name}`)
    }
    if (journal && !isDurableJournalSuccessor(journal, candidate)) {
      throw new Error(`Scaffold transaction journal generation is not a durable successor: ${generation.name}`)
    }
    journal = candidate
  }
  return journal
}

async function validateOwnedTransaction(root, transactionRelativePath, ownershipTokens, allowedPhases) {
  await assertNoSymlink(root, transactionRelativePath)
  const operationName = path.posix.basename(transactionRelativePath)
  const operationId = operationName.startsWith('.completed-')
    ? operationName.slice('.completed-'.length)
    : operationName.startsWith('.rolled-back-')
      ? operationName.slice('.rolled-back-'.length)
      : operationName
  const markerPath = path.join(root, transactionRelativePath, ownershipMarkerFileName)
  let markerFile
  try {
    markerFile = await readNoFollow(markerPath)
  } catch (error) {
    throw new Error(`Scaffold refuses transaction without a readable ownership marker: ${transactionRelativePath}`, { cause: error })
  }
  authenticateOwnershipMarker(markerFile.source, operationId, ownershipTokens)
  const journal = await readJournal(root, transactionRelativePath, operationId)
  if (journal.ownershipMarkerDigest !== markerFile.digest) {
    throw new Error(`Scaffold transaction ownership marker does not match its journal: ${operationId}`)
  }
  if (!allowedPhases.includes(journal.phase)) {
    throw new Error(`Scaffold transaction phase ${journal.phase} is invalid for this operation: ${operationId}`)
  }
  await assertStableDirectory(root, transactionRelativePath, journal.transactionDirectoryIdentity)
  await validateManifestArtifactDirectoryStates(root, transactionRelativePath, journal)

  const expectedFiles = [
    `${transactionRelativePath}/${ownershipMarkerFileName}`,
    ...Array.from(
      { length: journal.generation + 1 },
      (_, generation) => `${transactionRelativePath}/${journalGenerationFileName(generation)}`,
    ),
    ...journal.ownedInventory.map((item) => `${transactionRelativePath}/${item.path}`),
  ].sort()
  const actualFiles = await listWorkspaceFiles(root, transactionRelativePath)
  let transitionedInventoryPrefix
  let acceptedRollbackTransition = false
  let acceptedCasTransition
  if (JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles)) {
    const transitionLayer = journal.phase === 'staged' && journal.nextAction === 'frontend-workspace'
      ? 'frontend'
      : journal.phase === 'frontend-committed' && journal.nextAction === 'backend-workspace'
        ? 'backend'
        : undefined
    if (transitionLayer) {
      const plan = planFromJournal(root, journal)
      const workspace = plan.entry[transitionLayer].workspace
      const transitionedFiles = expectedFiles
        .filter((relativePath) => !relativePath.startsWith(`${transactionRelativePath}/stage/${workspace}/`))
      const visibleWorkspace = await optionalLstat(path.join(root, workspace))
      if (
        visibleWorkspace?.isDirectory() &&
        JSON.stringify(actualFiles) === JSON.stringify(transitionedFiles) &&
        await workspaceMatchesPlan(plan, workspace)
      ) {
        transitionedInventoryPrefix = `stage/${workspace}/`
      }
    }
    const rollbackLayer = journal.phase === 'rolling-back' && journal.nextAction === 'quarantine-frontend'
      ? 'frontend'
      : journal.phase === 'rolling-back' && journal.nextAction === 'quarantine-backend'
        ? 'backend'
        : undefined
    if (!transitionedInventoryPrefix && rollbackLayer) {
      const plan = planFromJournal(root, journal)
      const workspace = plan.entry[rollbackLayer].workspace
      const rollbackWorkspace = `${transactionRelativePath}/rollback/${rollbackLayer}`
      const rollbackFiles = [...plan.files]
        .filter(([relativePath]) => relativePath.startsWith(`${workspace}/`))
        .map(([relativePath]) => `${rollbackWorkspace}${relativePath.slice(workspace.length)}`)
      const transitionedFiles = [...expectedFiles, ...rollbackFiles].sort()
      if (
        JSON.stringify(actualFiles) === JSON.stringify(transitionedFiles) &&
        await workspaceTreeMatchesPlan(plan, rollbackWorkspace, workspace)
      ) {
        acceptedRollbackTransition = true
      }
    }
    if (!transitionedInventoryPrefix && !acceptedRollbackTransition) {
      const allowedCasArtifacts = canonicalCasArtifactDigests(journal)
      for (const [ownedPath, digest] of allowedCasArtifacts) {
        if (!ownedPath.endsWith('.old')) continue
        const nextPath = ownedPath.replace(/\.old$/, '.next')
        const isMissingOriginalRetirement = /^cas\/rollback-artifact-\d+\.old$/.test(ownedPath) &&
          journal.manifestArtifacts[Number(/rollback-artifact-(\d+)/.exec(ownedPath)?.[1])]?.originalMissing === true
        if (!isMissingOriginalRetirement && !journal.ownedInventory.some((item) => item.path === nextPath)) continue
        const transitionedFiles = [...expectedFiles, `${transactionRelativePath}/${ownedPath}`].sort()
        if (JSON.stringify(actualFiles) !== JSON.stringify(transitionedFiles)) continue
        if (await fileDigestNoFollow(path.join(root, transactionRelativePath, ownedPath)) === digest) {
          acceptedCasTransition = ownedPath
          break
        }
      }
    }
    if (!transitionedInventoryPrefix && !acceptedRollbackTransition && !acceptedCasTransition) {
      throw new Error(`Scaffold transaction has an unexpected or incomplete phase inventory: ${operationId}`)
    }
  }
  for (const item of journal.ownedInventory) {
    if (transitionedInventoryPrefix && item.path.startsWith(transitionedInventoryPrefix)) continue
    const digest = await fileDigestNoFollow(path.join(root, transactionRelativePath, item.path))
    if (digest !== item.digest) {
      throw new Error(`Scaffold transaction owned file changed after journaling: ${item.path}`)
    }
  }
  await assertStableDirectory(root, transactionRelativePath, journal.transactionDirectoryIdentity)
  return journal
}

async function promoteCreatingTransaction(root, creatingRelativePath, operationId, ownershipTokens, hooks) {
  const markerRelativePath = `${creatingRelativePath}/${ownershipMarkerFileName}`
  let markerFile
  try {
    markerFile = await readNoFollow(path.join(root, markerRelativePath))
  } catch (error) {
    throw new Error(`Scaffold refuses foreign creating transaction without a readable ownership marker: ${creatingRelativePath}`, { cause: error })
  }
  authenticateOwnershipMarker(markerFile.source, operationId, ownershipTokens)
  const journal = await readJournal(root, creatingRelativePath, operationId)
  if (journal.phase !== 'staged' || journal.ownershipMarkerDigest !== markerFile.digest) {
    throw new Error(`Scaffold creating transaction marker or journal does not match: ${operationId}`)
  }
  await assertStableDirectory(root, creatingRelativePath, journal.transactionDirectoryIdentity)

  const expectedFiles = [
    markerRelativePath,
    ...Array.from(
      { length: journal.generation + 1 },
      (_, generation) => `${creatingRelativePath}/${journalGenerationFileName(generation)}`,
    ),
    ...journal.ownedInventory.map((item) => `${creatingRelativePath}/${item.path}`),
  ].sort()
  const actualFiles = await listWorkspaceFiles(root, creatingRelativePath)
  if (JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles)) {
    throw new Error(`Scaffold creating transaction has an unexpected or incomplete file inventory: ${operationId}`)
  }
  for (const item of journal.ownedInventory) {
    const digest = await fileDigestNoFollow(path.join(root, creatingRelativePath, item.path))
    if (digest !== item.digest) {
      throw new Error(`Scaffold creating transaction owned file changed after journaling: ${item.path}`)
    }
  }

  const plan = planFromJournal(root, journal)
  for (const layer of ['frontend', 'backend']) {
    const stagedWorkspace = `${creatingRelativePath}/stage/${plan.entry[layer].workspace}`
    await assertStableDirectory(root, stagedWorkspace, journal.stagedDirectoryIdentities[layer])
    if (!(await workspaceTreeMatchesPlan(plan, stagedWorkspace, plan.entry[layer].workspace))) {
      throw new Error(`Scaffold creating transaction has invalid ${layer} staged content: ${operationId}`)
    }
  }

  const transactionRelativePath = `${transactionRootRelativePath}/${operationId}`
  const creatingIdentity = journal.transactionDirectoryIdentity
  const transactionRootIdentity = await directoryIdentity(root, transactionRootRelativePath)
  await identityBoundRenameDirectory({
    root,
    sourceRelativePath: creatingRelativePath,
    destinationRelativePath: transactionRelativePath,
    expectedSourceIdentity: creatingIdentity,
    expectedSourceParentIdentity: transactionRootIdentity,
    expectedDestinationParentIdentity: transactionRootIdentity,
    async beforeMutation() {
      await callBoundary(hooks, 'transaction:before-journal-rename', { root, transactionRelativePath })
      await assertStableDirectory(root, transactionRootRelativePath, transactionRootIdentity)
      await assertStableDirectory(root, creatingRelativePath, creatingIdentity)
      if (await optionalLstat(path.join(root, transactionRelativePath))) {
        throw new Error(`Scaffold transaction target appeared concurrently: ${operationId}`)
      }
    },
  })
  return { journal, transactionRelativePath }
}

async function manifestArtifactEvaluationOptions(root) {
  const contractsRoot = path.join(root, 'trada/foundation/contracts')
  const contractsStat = await optionalLstat(contractsRoot)
  if (!contractsStat) return { contractsRoot: undefined, includeSharedDist: true, includeContractsDist: false }
  if (contractsStat.isSymbolicLink() || !contractsStat.isDirectory()) {
    throw new Error('Manifest artifact contracts root is not a real directory')
  }
  return { contractsRoot, includeSharedDist: true, includeContractsDist: true }
}

async function assertCompletedTransactionLiveState(plan) {
  for (const layer of ['frontend', 'backend']) {
    const workspace = plan.entry[layer].workspace
    if (!(await workspaceTreeMatchesPlan(plan, workspace, workspace))) {
      throw new Error(`Completed scaffold live ${layer} workspace no longer matches its transaction`)
    }
  }
  for (const [relativePath, expectedSource] of [
    [manifestRelativePath, plan.nextManifestSource],
    ['package.json', plan.nextRootPackageSource],
    ...plan.manifestArtifacts.map((artifact) => [artifact.relativePath, artifact.nextSource]),
  ]) {
    let current
    try {
      current = await readNoFollow(path.join(plan.root, relativePath))
    } catch (error) {
      throw new Error(`Completed scaffold live artifact is missing or unsafe: ${relativePath}`, { cause: error })
    }
    if (current.source !== expectedSource) {
      throw new Error(`Completed scaffold live artifact no longer matches its transaction: ${relativePath}`)
    }
  }
  const artifacts = await evaluateAppManifestArtifacts(
    path.join(plan.root, 'trada/foundation/shared'),
    await manifestArtifactEvaluationOptions(plan.root),
  )
  if (!artifacts.ok) {
    throw new Error(`Completed scaffold live generated artifacts are stale: ${artifacts.staleFiles.join(', ')}`)
  }
}

async function recoverCompletedTransaction(root, transactionRelativePath, operationId, hooks, ownershipTokens, requestedEntry) {
  const journal = await validateOwnedTransaction(root, transactionRelativePath, ownershipTokens, ['checks-complete'])
  if (journal.operationId !== operationId) throw new Error('Completed scaffold transaction identity mismatch')
  const plan = planFromJournal(root, journal)
  if (plan.entry.key === requestedEntry.key) {
    if (
      journal.requestDigest !== sha256(json(requestedEntry)) ||
      json(plan.entry) !== json(requestedEntry)
    ) {
      throw new Error(`Completed scaffold request does not match the retained ${requestedEntry.key} transaction`)
    }
    await assertCompletedTransactionLiveState(plan)
  }
  const verification = verificationFromJournal(journal)
  await callBoundary(hooks, 'recovery:before-completed-cleanup', { root, transactionRelativePath })
  await retainAuthenticatedTransaction({
    root,
    transactionRelativePath,
    ownershipTokens,
    allowedPhases: ['checks-complete'],
    hooks,
    finalBoundary: 'recovery:after-final-validate-before-retain',
  })
  return { mode: 'recovered', entry: plan.entry, files: plan.filePaths, ...verification }
}

async function recoverPendingTransactions(root, hooks, ownershipTokens, requestedEntry) {
  await ensureDirectory(root, transactionRootRelativePath)
  const recovered = []
  for (const entry of await readdir(path.join(root, transactionRootRelativePath), { withFileTypes: true })) {
    const transactionRelativePath = `${transactionRootRelativePath}/${entry.name}`
    const entryStat = await lstat(path.join(root, transactionRelativePath))
    if (entryStat.isSymbolicLink()) throw new Error(`Scaffold transaction path is a symbolic link: ${entry.name}`)
    if (!entryStat.isDirectory()) throw new Error(`Unsupported scaffold transaction entry: ${entry.name}`)
    if (entry.name.startsWith('.creating-')) {
      const operationId = entry.name.slice('.creating-'.length)
      const promoted = await promoteCreatingTransaction(
        root,
        transactionRelativePath,
        operationId,
        ownershipTokens,
        hooks,
      )
      recovered.push(await finishTransaction(
        root,
        promoted.transactionRelativePath,
        promoted.journal,
        hooks,
        ownershipTokens,
      ))
      continue
    }
    if (entry.name.startsWith('.completed-')) {
      recovered.push(await recoverCompletedTransaction(
        root,
        transactionRelativePath,
        entry.name.slice('.completed-'.length),
        hooks,
        ownershipTokens,
        requestedEntry,
      ))
      continue
    }
    if (entry.name.startsWith('.rolled-back-')) {
      await retainAuthenticatedTransaction({
        root,
        transactionRelativePath,
        ownershipTokens,
        allowedPhases: ['rollback-ready'],
        hooks,
        finalBoundary: 'rollback-tombstone:validate',
      })
      continue
    }
    const journal = await validateOwnedTransaction(
      root,
      transactionRelativePath,
      ownershipTokens,
      [...Object.keys(transactionPhaseRank), 'rolling-back', 'rollback-ready'],
    )
    if (journal.phase === 'rolling-back') {
      await rollbackTransaction(root, transactionRelativePath, journal, hooks, ownershipTokens)
      continue
    }
    if (journal.phase === 'rollback-ready') {
      const rolledBackRelativePath = `${transactionRootRelativePath}/.rolled-back-${journal.operationId}`
      if (await optionalLstat(path.join(root, rolledBackRelativePath))) {
        throw new Error(`Rolled-back scaffold transaction marker already exists: ${journal.operationId}`)
      }
      await assertStableDirectory(root, transactionRelativePath, journal.transactionDirectoryIdentity)
      const transactionRootIdentity = await directoryIdentity(root, transactionRootRelativePath)
      await identityBoundRenameDirectory({
        root,
        sourceRelativePath: transactionRelativePath,
        destinationRelativePath: rolledBackRelativePath,
        expectedSourceIdentity: journal.transactionDirectoryIdentity,
        expectedSourceParentIdentity: transactionRootIdentity,
        expectedDestinationParentIdentity: transactionRootIdentity,
      })
      await retainAuthenticatedTransaction({
        root,
        transactionRelativePath: rolledBackRelativePath,
        ownershipTokens,
        allowedPhases: ['rollback-ready'],
        hooks,
        finalBoundary: 'rollback-recovery:after-final-validate-before-retain',
      })
      continue
    }
    recovered.push(await finishTransaction(root, transactionRelativePath, journal, hooks, ownershipTokens))
  }
  return recovered
}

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

async function prepareTransaction(plan, hooks, lock) {
  await activateScaffoldLockToken(plan.root, lock)
  await ensureDirectory(plan.root, transactionRootRelativePath)
  const operationId = `${plan.entry.key}-${Date.now()}-${randomBytes(6).toString('hex')}`
  const creatingName = `.creating-${operationId}`
  const creatingRelativePath = `${transactionRootRelativePath}/${creatingName}`
  const bootstrapRelativePath = `.codex-local/scaffold-bootstrap-${operationId}`
  const privateRootIdentity = await directoryIdentity(plan.root, '.codex-local')
  const transactionRootIdentity = await directoryIdentity(plan.root, transactionRootRelativePath)
  await createDirectoryExclusive(
    plan.root,
    '.codex-local',
    path.posix.basename(bootstrapRelativePath),
    0o700,
    privateRootIdentity,
  )
  const ownershipMarkerSource = createOwnershipMarker(operationId, lock.token)
  await writeDurableNewFile(
    plan.root,
    `${bootstrapRelativePath}/${ownershipMarkerFileName}`,
    ownershipMarkerSource,
  )
  await callBoundary(hooks, 'transaction:bootstrap-marker-durable-before-journal', {
    root: plan.root,
    bootstrapRelativePath,
  })
  await writeStagedFiles(plan.root, bootstrapRelativePath, plan.files)
  await stageMissingManifestArtifactParents(plan, bootstrapRelativePath)
  const journal = journalFromPlan(plan, operationId)
  journal.ownershipMarkerDigest = sha256(ownershipMarkerSource)
  journal.transactionDirectoryIdentity = await directoryIdentity(plan.root, bootstrapRelativePath)
  journal.stagedDirectoryIdentities = {
    frontend: await directoryIdentity(plan.root, `${bootstrapRelativePath}/stage/${plan.entry.frontend.workspace}`),
    backend: await directoryIdentity(plan.root, `${bootstrapRelativePath}/stage/${plan.entry.backend.workspace}`),
  }
  journal.ownedInventory = await captureOwnedInventory(plan.root, bootstrapRelativePath)
  await persistJournal(plan.root, bootstrapRelativePath, journal, hooks)
  await identityBoundRenameDirectory({
    root: plan.root,
    sourceRelativePath: bootstrapRelativePath,
    destinationRelativePath: creatingRelativePath,
    expectedSourceIdentity: journal.transactionDirectoryIdentity,
    expectedSourceParentIdentity: privateRootIdentity,
    expectedDestinationParentIdentity: transactionRootIdentity,
    async beforeMutation() {
      await callBoundary(hooks, 'transaction:before-bootstrap-publish', {
        root: plan.root,
        bootstrapRelativePath,
        creatingRelativePath,
      })
      await assertStableDirectory(plan.root, '.codex-local', privateRootIdentity)
      await assertStableDirectory(plan.root, transactionRootRelativePath, transactionRootIdentity)
      if (await optionalLstat(path.join(plan.root, creatingRelativePath))) {
        throw new Error(`Scaffold bootstrap target appeared concurrently: ${operationId}`)
      }
    },
  })
  const promoted = await promoteCreatingTransaction(
    plan.root,
    creatingRelativePath,
    operationId,
    lock.ownershipTokens,
    hooks,
  )
  const { transactionRelativePath } = promoted
  await callBoundary(hooks, 'transaction:journal-prepared', { root: plan.root, transactionRelativePath })
  return promoted
}

async function runWorkspaceVerificationCommand(label, executable, arguments_, cwd) {
  try {
    await execFileAsync(process.execPath, [executable, ...arguments_], {
      cwd,
      env: { ...process.env, NO_COLOR: '1' },
      maxBuffer: 10 * 1024 * 1024,
      timeout: 45_000,
    })
  } catch (error) {
    const details = [error?.stdout, error?.stderr]
      .filter((output) => typeof output === 'string' && output.trim())
      .join('\n')
    throw new Error(`${label} failed${details ? `:\n${details}` : ''}`, { cause: error })
  }
}

async function verifyGeneratedWorkspaces(plan, transactionRelativePath, hooks) {
  const toolchain = resolveWorkspaceVerificationToolchain(plan.root)
  const frontendRoot = path.join(plan.root, plan.entry.frontend.workspace)
  const backendRoot = path.join(plan.root, plan.entry.backend.workspace)
  const verificationRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-scaffold-verification-'))
  try {
    await runWorkspaceVerificationCommand(
      'Generated frontend TypeScript check',
      toolchain.tscPath,
      ['-p', 'tsconfig.app.json', '--noEmit', '--incremental', 'false', '--pretty', 'false'],
      frontendRoot,
    )
    await runWorkspaceVerificationCommand(
      'Generated backend TypeScript build',
      toolchain.tscPath,
      ['-p', 'tsconfig.json', '--outDir', path.join(verificationRoot, 'backend-dist'), '--incremental', 'false', '--pretty', 'false'],
      backendRoot,
    )
    await runWorkspaceVerificationCommand('Generated frontend lint', toolchain.eslintPath, ['.'], frontendRoot)
    await runWorkspaceVerificationCommand('Generated backend lint', toolchain.eslintPath, ['.'], backendRoot)

    const viteModuleUrl = pathToFileURL(createRequire(path.join(plan.root, 'package.json')).resolve('vite')).href
    const viteConfigProbePath = path.join(verificationRoot, 'vite-config-probe.mjs')
    const viteConfigProbe = `import { loadConfigFromFile } from ${JSON.stringify(viteModuleUrl)}

const loaded = await loadConfigFromFile(
  { command: 'serve', mode: 'test', isSsrBuild: false, isPreview: false },
  ${JSON.stringify(path.join(frontendRoot, 'vite.config.ts'))},
)
const config = loaded?.config
if (!config || typeof config !== 'object' || !config.server?.proxy || !config.test) {
  throw new Error('Generated Vite config is missing its proxy or test contract')
}
`
    await writeFile(viteConfigProbePath, viteConfigProbe, { flag: 'wx', mode: 0o600 })
    await runWorkspaceVerificationCommand(
      'Generated frontend Vite config load',
      viteConfigProbePath,
      [],
      frontendRoot,
    )
    await callBoundary(hooks, 'verification:after-vite-config-load', { root: plan.root, transactionRelativePath })

    const viteBuildProbePath = path.join(verificationRoot, 'vite-production-build.mjs')
    const viteBuildProbe = `import { build } from ${JSON.stringify(viteModuleUrl)}

await build({
  configFile: ${JSON.stringify(path.join(frontendRoot, 'vite.config.ts'))},
  logLevel: 'silent',
  build: {
    outDir: ${JSON.stringify(path.join(verificationRoot, 'frontend-dist'))},
    emptyOutDir: true,
  },
})
`
    await writeFile(viteBuildProbePath, viteBuildProbe, { flag: 'wx', mode: 0o600 })
    await runWorkspaceVerificationCommand(
      'Generated frontend Vite production build',
      viteBuildProbePath,
      [],
      frontendRoot,
    )

    return {
      verified: true,
      verificationLevel: 'workspace',
      workspaceVerification: {
        status: 'passed',
        checks: [
          'frontend-typescript',
          'backend-typescript-build',
          'frontend-eslint',
          'backend-eslint',
          'vite-config-load',
          'vite-production-build',
        ],
      },
    }
  } finally {
    await rm(verificationRoot, { recursive: true, force: true })
  }
}

async function verifyGeneratedScaffold(plan, transactionRelativePath, hooks) {
  const manifest = validateCurrentManifest(JSON.parse(await readFile(path.join(plan.root, manifestRelativePath), 'utf8')))
  const entry = manifest.apps.find((candidate) => candidate.key === plan.entry.key)
  if (!entry || entry.runtimeEnabled !== false || entry.grantable !== false || entry.kind !== 'business-app') {
    throw new Error('Generated manifest contract is missing or enabled unexpectedly')
  }
  for (const [relativePath, expected] of plan.files) {
    const actual = await readFile(path.join(plan.root, relativePath), 'utf8')
    if (actual !== expected) throw new Error(`Generated file failed verification: ${relativePath}`)
  }
  for (const artifact of plan.manifestArtifacts) {
    const actual = await readNoFollow(path.join(plan.root, artifact.relativePath))
    if (actual.source !== artifact.nextSource || actual.digest !== artifact.nextDigest) {
      throw new Error(`Generated manifest artifact failed exact verification: ${artifact.relativePath}`)
    }
  }
  const artifacts = await evaluateAppManifestArtifacts(
    path.join(plan.root, 'trada/foundation/shared'),
    await manifestArtifactEvaluationOptions(plan.root),
  )
  if (!artifacts.ok) throw new Error(`Generated manifest artifacts are stale: ${artifacts.staleFiles.join(', ')}`)
  const boundaries = await evaluateDependencyBoundaries({ repoRoot: plan.root })
  if (!boundaries.ok) {
    throw new Error(`Generated App violates architecture boundaries: ${JSON.stringify(boundaries.violations)}`)
  }
  return {
    architectureVerified: true,
    ...await verifyGeneratedWorkspaces(plan, transactionRelativePath, hooks),
  }
}

export async function runTradaAppScaffold({ root = defaultRepositoryRoot, input, write = false, testHooks }) {
  if (!write) {
    const plan = await planTradaAppScaffold({ root, input })
    return {
      mode: 'dry-run',
      entry: plan.entry,
      files: plan.filePaths,
      architectureVerified: false,
      verified: false,
      verificationLevel: 'plan-only',
    }
  }
  const requestedRoot = path.resolve(root)
  const requestedRootStat = await lstat(requestedRoot)
  if (requestedRootStat.isSymbolicLink()) throw new Error(`Scaffold root may not be a symbolic link: ${requestedRoot}`)
  const repositoryRoot = await realpath(requestedRoot)
  const requestedEntry = scaffoldEntryFromInput(input)
  await preflightWorkspaceVerification(repositoryRoot)
  const lock = await acquireScaffoldLock(repositoryRoot, testHooks)
  try {
    const recovered = await recoverPendingTransactions(repositoryRoot, testHooks, lock.ownershipTokens, requestedEntry)
    const recoveredRequested = recovered.find((result) => result.entry.key === input?.key)
    if (recoveredRequested) return recoveredRequested
    const plan = await planTradaAppScaffold({ root: repositoryRoot, input })
    plan.manifestArtifacts = await prepareManifestArtifactPlan(plan)
    const { journal, transactionRelativePath } = await prepareTransaction(plan, testHooks, lock)
    try {
      const result = await finishTransaction(
        repositoryRoot,
        transactionRelativePath,
        journal,
        testHooks,
        lock.ownershipTokens,
      )
      return { ...result, mode: 'write' }
    } catch (error) {
      try {
        await rollbackTransaction(
          repositoryRoot,
          transactionRelativePath,
          journal,
          testHooks,
          lock.ownershipTokens,
        )
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], 'Scaffold failed and automatic rollback stopped safely')
      }
      throw error
    }
  } finally {
    await releaseScaffoldLock(repositoryRoot, lock)
  }
}

function usage() {
  return `Usage:
  npm run scaffold:app -- --key <lowercase-key> --label <label> --port <port> \\
    --public-path </trada/key/> --api-path </trada/key/api> [--write] [--root <path>]

The default mode is dry-run. Only --write creates files. Generated Apps remain
runtimeEnabled=false and grantable=false and receive no deployment wiring.`
}

function parseCli(argv) {
  const values = {}
  let write = false
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--write') {
      write = true
      continue
    }
    if (argument === '--help' || argument === '-h') return { help: true }
    const field = {
      '--key': 'key',
      '--label': 'label',
      '--port': 'port',
      '--public-path': 'publicBasePath',
      '--api-path': 'apiBasePath',
      '--root': 'root',
    }[argument]
    if (!field) throw new Error(`Unknown option: ${argument}`)
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) throw new Error(`${argument} requires a value`)
    values[field] = value
    index += 1
  }
  return {
    help: false,
    write,
    root: values.root,
    input: {
      key: values.key,
      label: values.label,
      port: values.port,
      publicBasePath: values.publicBasePath,
      apiBasePath: values.apiBasePath,
    },
  }
}

async function main() {
  const options = parseCli(process.argv.slice(2))
  if (options.help) {
    console.log(usage())
    return
  }
  const killBoundary = process.env.TRADA_SCAFFOLD_TEST_KILL_AT
  const failBoundary = process.env.TRADA_SCAFFOLD_TEST_FAIL_AT
  const testHooks = killBoundary || failBoundary
    ? {
        onBoundary(name) {
          if (name === killBoundary) process.kill(process.pid, 'SIGKILL')
          if (name === failBoundary) throw new Error(`Induced scaffold failure at ${name}`)
        },
      }
    : undefined
  const result = await runTradaAppScaffold({ ...options, testHooks })
  const verificationLabel = result.verified
    ? 'workspace build, lint, and architecture verified'
    : 'not yet verified'
  const resultLabel = result.mode === 'write'
    ? `Scaffold written (${verificationLabel})`
    : result.mode === 'recovered'
      ? `Scaffold transaction recovered (${verificationLabel})`
      : 'Dry-run scaffold plan'
  console.log(`${resultLabel}: ${result.entry.key}`)
  console.log(`Manifest: runtimeEnabled=${result.entry.runtimeEnabled}, grantable=${result.entry.grantable}`)
  for (const file of result.files) console.log(`- ${file}`)
  if (result.mode === 'dry-run') console.log('No files were written. Re-run with --write after reviewing this plan.')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
