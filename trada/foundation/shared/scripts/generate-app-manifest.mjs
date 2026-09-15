import { execFile, spawn } from 'node:child_process'
import { accessSync, constants as fsConstants, statSync } from 'node:fs'
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const defaultPackageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const defaultContractsRoot = path.resolve(defaultPackageRoot, '../contracts')
const execFileAsync = promisify(execFile)
const require = createRequire(import.meta.url)
const tscPath = require.resolve('typescript/bin/tsc')

const privateDirectoryProgram = String.raw`
import os
import stat
import sys

expected_dev, expected_ino, mode_text, *segments = sys.argv[1:]
root = os.fstat(3)
if not stat.S_ISDIR(root.st_mode) or str(root.st_dev) != expected_dev or str(root.st_ino) != expected_ino:
    raise RuntimeError("private directory root identity changed")
current_fd = os.dup(3)
try:
    for segment in segments:
        if os.path.basename(segment) != segment or segment in ("", ".", ".."):
            raise RuntimeError("private directory accepts simple segments only")
        try:
            os.mkdir(segment, int(mode_text, 8), dir_fd=current_fd)
        except FileExistsError:
            pass
        next_fd = os.open(segment, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0), dir_fd=current_fd)
        value = os.fstat(next_fd)
        if not stat.S_ISDIR(value.st_mode):
            raise RuntimeError("private directory segment is not a directory")
        os.close(current_fd)
        current_fd = next_fd
    os.fsync(current_fd)
finally:
    os.close(current_fd)
`

const atomicInstallProgram = String.raw`
import ctypes
import errno
import hashlib
import os
import platform
import stat
import sys
import time

target_name, temporary_name, terminal_name, parent_dev, parent_ino, terminal_dev, terminal_ino, expected_dev, expected_ino, expected_digest, next_digest, pause_path, resume_path = sys.argv[1:]
for name in (target_name, temporary_name, terminal_name):
    if os.path.basename(name) != name:
        raise RuntimeError("atomic artifact install accepts basenames only")
parent = os.fstat(3)
if not stat.S_ISDIR(parent.st_mode) or str(parent.st_dev) != parent_dev or str(parent.st_ino) != parent_ino:
    raise RuntimeError("atomic artifact parent identity changed")
terminal = os.fstat(4)
if not stat.S_ISDIR(terminal.st_mode) or str(terminal.st_dev) != terminal_dev or str(terminal.st_ino) != terminal_ino:
    raise RuntimeError("atomic artifact terminal identity changed")

def snapshot(fd, name):
    file_fd = os.open(name, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0), dir_fd=fd)
    try:
        value = os.fstat(file_fd)
        if not stat.S_ISREG(value.st_mode):
            raise RuntimeError("managed artifact is not a regular file")
        digest = hashlib.sha256()
        while True:
            chunk = os.read(file_fd, 1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
        return str(value.st_dev), str(value.st_ino), digest.hexdigest()
    finally:
        os.close(file_fd)

def rename_with_flag(source_fd, source_name, destination_fd, destination_name, mode):
    libc = ctypes.CDLL(None, use_errno=True)
    system = platform.system()
    encoded_source = os.fsencode(source_name)
    encoded_destination = os.fsencode(destination_name)
    if system == "Darwin" and hasattr(libc, "renameatx_np"):
        function = libc.renameatx_np
        function.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        function.restype = ctypes.c_int
        flag = (0x00000002 if mode == "exchange" else 0x00000004) | 0x00000010
    elif system == "Linux" and hasattr(libc, "renameat2"):
        function = libc.renameat2
        function.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        function.restype = ctypes.c_int
        flag = 0x00000002 if mode == "exchange" else 0x00000001
    else:
        raise RuntimeError("no supported atomic artifact rename primitive")
    if function(source_fd, encoded_source, destination_fd, encoded_destination, flag) != 0:
        error_number = ctypes.get_errno()
        raise OSError(error_number, os.strerror(error_number))

source = sys.stdin.buffer.read()
if hashlib.sha256(source).hexdigest() != next_digest:
    raise RuntimeError("atomic artifact input digest changed")
flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_NOFOLLOW", 0)
temporary_fd = os.open(temporary_name, flags, 0o644, dir_fd=3)
try:
    offset = 0
    while offset < len(source):
        offset += os.write(temporary_fd, source[offset:])
    os.fsync(temporary_fd)
finally:
    os.close(temporary_fd)

next_identity = snapshot(3, temporary_name)
expected_old = (expected_dev, expected_ino, expected_digest)
swapped = False
try:
    if expected_dev == "missing":
        rename_with_flag(3, temporary_name, 3, target_name, "no-replace")
    else:
        rename_with_flag(3, temporary_name, 3, target_name, "exchange")
        swapped = True
        if pause_path != "-":
            with open(pause_path, "x", encoding="utf8") as marker:
                marker.write("exchanged\n")
                marker.flush()
                os.fsync(marker.fileno())
            for _ in range(2000):
                if os.path.exists(resume_path):
                    break
                time.sleep(0.005)
            else:
                raise RuntimeError("atomic artifact test hook timed out")
        old_identity = snapshot(3, temporary_name)
        installed_identity = snapshot(3, target_name)
        if old_identity != expected_old:
            if installed_identity == next_identity:
                rename_with_flag(3, temporary_name, 3, target_name, "exchange")
            else:
                rename_with_flag(3, temporary_name, 4, terminal_name, "no-replace")
            swapped = False
            raise RuntimeError("managed artifact changed concurrently; foreign target preserved")
        if installed_identity != next_identity:
            rename_with_flag(3, temporary_name, 4, terminal_name, "no-replace")
            swapped = False
            raise RuntimeError("installed target changed concurrently; FOREIGN preserved and old artifact retained")
    if snapshot(3, target_name) != next_identity:
        raise RuntimeError("atomic artifact install target identity changed")
    os.fsync(3)
    if swapped:
        rename_with_flag(3, temporary_name, 4, terminal_name, "no-replace")
        swapped = False
        os.fsync(4)
except BaseException:
    if swapped:
        try:
            if snapshot(3, target_name) == next_identity:
                rename_with_flag(3, temporary_name, 3, target_name, "exchange")
            else:
                rename_with_flag(3, temporary_name, 4, terminal_name, "no-replace")
            swapped = False
        except BaseException:
            try:
                rename_with_flag(3, temporary_name, 4, terminal_name, "no-replace")
                swapped = False
            except BaseException:
                pass
    try:
        if snapshot(3, temporary_name) == next_identity:
            os.unlink(temporary_name, dir_fd=3)
    except (FileNotFoundError, OSError, RuntimeError):
        pass
    raise
`

const atomicRetireProgram = String.raw`
import ctypes
import hashlib
import os
import platform
import stat
import sys

target_name, terminal_name, parent_dev, parent_ino, terminal_dev, terminal_ino, expected_dev, expected_ino, expected_digest = sys.argv[1:]
for name in (target_name, terminal_name):
    if os.path.basename(name) != name:
        raise RuntimeError("atomic artifact retirement accepts basenames only")

def assert_directory(fd, expected_dev, expected_ino):
    value = os.fstat(fd)
    if not stat.S_ISDIR(value.st_mode) or str(value.st_dev) != expected_dev or str(value.st_ino) != expected_ino:
        raise RuntimeError("atomic artifact retirement directory identity changed")

def snapshot(fd, name):
    file_fd = os.open(name, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0), dir_fd=fd)
    try:
        value = os.fstat(file_fd)
        if not stat.S_ISREG(value.st_mode):
            raise RuntimeError("retired artifact is not a regular file")
        digest = hashlib.sha256()
        while True:
            chunk = os.read(file_fd, 1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
        return str(value.st_dev), str(value.st_ino), digest.hexdigest()
    finally:
        os.close(file_fd)

def rename_no_replace(source_fd, source_name, destination_fd, destination_name):
    libc = ctypes.CDLL(None, use_errno=True)
    system = platform.system()
    encoded_source = os.fsencode(source_name)
    encoded_destination = os.fsencode(destination_name)
    if system == "Darwin" and hasattr(libc, "renameatx_np"):
        function = libc.renameatx_np
        function.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        function.restype = ctypes.c_int
        flag = 0x00000004 | 0x00000010
    elif system == "Linux" and hasattr(libc, "renameat2"):
        function = libc.renameat2
        function.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        function.restype = ctypes.c_int
        flag = 0x00000001
    else:
        raise RuntimeError("no supported atomic artifact retirement primitive")
    if function(source_fd, encoded_source, destination_fd, encoded_destination, flag) != 0:
        error_number = ctypes.get_errno()
        raise OSError(error_number, os.strerror(error_number))

assert_directory(3, parent_dev, parent_ino)
assert_directory(4, terminal_dev, terminal_ino)
expected = (expected_dev, expected_ino, expected_digest)
if snapshot(3, target_name) != expected:
    raise RuntimeError("superseded artifact changed before retirement")
rename_no_replace(3, target_name, 4, terminal_name)
try:
    if snapshot(4, terminal_name) != expected:
        rename_no_replace(4, terminal_name, 3, target_name)
        raise RuntimeError("foreign artifact was restored after retirement race")
except BaseException:
    try:
        os.stat(target_name, dir_fd=3, follow_symlinks=False)
    except FileNotFoundError:
        try:
            rename_no_replace(4, terminal_name, 3, target_name)
        except BaseException:
            pass
    raise
os.fsync(3)
os.fsync(4)
`

function artifactPaths(packageRoot) {
  return {
    source: path.join(packageRoot, 'src', 'app-manifest.json'),
    generated: path.join(packageRoot, 'src', 'appManifest.generated.ts'),
    dist: path.join(packageRoot, 'dist', 'app-manifest.json'),
  }
}

function contractsRootFor(packageRoot, options) {
  if (Object.hasOwn(options, 'contractsRoot')) return options.contractsRoot
  return path.resolve(packageRoot) === defaultPackageRoot ? defaultContractsRoot : undefined
}

function terminalRootRequest(packageRoot, options) {
  if (Object.hasOwn(options, 'terminalRoot')) {
    return { base: path.resolve(packageRoot), target: path.resolve(options.terminalRoot) }
  }
  if (path.resolve(packageRoot) === defaultPackageRoot) {
    const repositoryRoot = path.resolve(packageRoot, '../../..')
    return {
      base: repositoryRoot,
      target: path.join(repositoryRoot, '.codex-local/manifest-generator-terminal'),
    }
  }
  return {
    base: path.resolve(packageRoot),
    target: path.resolve(packageRoot, '.codex-local/manifest-generator-terminal'),
  }
}

function sha256(source) {
  return createHash('sha256').update(source).digest('hex')
}

async function optionalLstat(target) {
  try {
    return await lstat(target)
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return undefined
    throw error
  }
}

async function assertNoSymlinkPath(root, target) {
  const absoluteRoot = path.resolve(root)
  const absoluteTarget = path.resolve(target)
  const relative = path.relative(absoluteRoot, absoluteTarget)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Managed artifact escapes its package root: ${target}`)
  }
  let current = absoluteRoot
  const rootStat = await lstat(current)
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(`Managed package root is not a real directory: ${root}`)
  }
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment)
    const value = await optionalLstat(current)
    if (!value) return
    if (value.isSymbolicLink()) {
      throw new Error(`Managed artifact path contains a symbolic link: ${path.relative(absoluteRoot, current)}`)
    }
  }
}

async function assertTreeContainsOnlyRealFiles(root, label) {
  async function visit(relativeRoot = '') {
    const entries = await readdir(path.join(root, relativeRoot), { withFileTypes: true })
    for (const entry of entries) {
      const relativePath = path.posix.join(relativeRoot, entry.name)
      if (entry.isDirectory()) await visit(relativePath)
      else if (!entry.isFile()) {
        throw new Error(`${label} contains a symbolic link or unsupported entry: ${relativePath}`)
      }
    }
  }
  await visit()
}

async function assertRealDirectory(root, target) {
  const absoluteRoot = path.resolve(root)
  const absoluteTarget = path.resolve(target)
  const relative = path.relative(absoluteRoot, absoluteTarget)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Managed directory escapes its package root: ${target}`)
  }
  let current = absoluteRoot
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment)
    const created = await lstat(current)
    if (created.isSymbolicLink() || !created.isDirectory()) {
      throw new Error(`Managed artifact parent is not a real directory: ${current}`)
    }
  }
}

async function readNoFollowSnapshot(file) {
  const handle = await open(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
  try {
    const [source, value] = await Promise.all([handle.readFile('utf8'), handle.stat()])
    if (!value.isFile()) throw new Error(`Managed artifact is not a regular file: ${file}`)
    return {
      source,
      digest: sha256(source),
      dev: String(value.dev),
      ino: String(value.ino),
    }
  } finally {
    await handle.close()
  }
}

function resolvePythonExecutable() {
  for (const directory of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!directory) continue
    const candidate = path.resolve(directory, 'python3')
    try {
      if (!statSync(candidate).isFile()) continue
      accessSync(candidate, fsConstants.X_OK)
      return candidate
    } catch {
      // Continue through PATH.
    }
  }
  throw new Error('python3 is required for atomic manifest artifact installation')
}

async function ensureBoundDirectory(base, target, mode) {
  const relative = path.relative(base, target)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Manifest generator directory must be a descendant of its bound root')
  }
  const segments = relative.split(path.sep)
  const baseHandle = await open(base, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
  try {
    const baseStat = await baseHandle.stat()
    if (!baseStat.isDirectory()) {
      throw new Error('Manifest generator terminal base is not a stable real directory')
    }
    let stderr = ''
    const result = await new Promise((resolve, reject) => {
      const child = spawn(resolvePythonExecutable(), [
        '-c',
        privateDirectoryProgram,
        String(baseStat.dev),
        String(baseStat.ino),
        mode.toString(8),
        ...segments,
      ], {
        stdio: ['ignore', 'ignore', 'pipe', baseHandle.fd],
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk) => { stderr += chunk })
      child.once('error', reject)
      child.once('close', (status, signal) => resolve({ status, signal }))
    })
    if (result.status !== 0) {
      throw new Error(`Bound manifest directory creation failed (status=${result.status}, signal=${result.signal ?? 'none'}${stderr.trim() ? `, stderr=${stderr.trim()}` : ''})`)
    }
  } finally {
    await baseHandle.close()
  }
  await assertNoSymlinkPath(base, target)
  const value = await stat(target)
  if (!value.isDirectory()) throw new Error('Bound manifest directory is not a real directory')
  return target
}

async function ensurePrivateTerminalRoot(packageRoot, options) {
  const { base, target } = terminalRootRequest(packageRoot, options)
  await ensureBoundDirectory(base, target, 0o700)
  const value = await stat(target)
  if ((value.mode & 0o077) !== 0) {
    throw new Error('Manifest generator terminal must be a mode-0700 real directory')
  }
  return target
}

function terminalArtifactName(provenance, digest, disposition, suffix) {
  if (
    !provenance ||
    !/^(shared|contracts)$/.test(provenance.role) ||
    !/^[a-f0-9]{16}$/.test(provenance.operationId) ||
    !provenance.relativePath ||
    provenance.relativePath.startsWith('/') ||
    provenance.relativePath.split('/').some((segment) => segment === '' || segment === '.' || segment === '..') ||
    !/^[a-f0-9]{64}$/.test(digest)
  ) {
    throw new Error('Manifest generator terminal provenance is invalid')
  }
  const encodedPath = encodeURIComponent(provenance.relativePath)
  const name = `${provenance.role}--${encodedPath}--${disposition}--${digest}--${provenance.operationId}.${suffix}`
  if (Buffer.byteLength(name) > 240) {
    throw new Error(`Manifest generator terminal provenance exceeds the safe filename limit: ${provenance.relativePath}`)
  }
  return name
}

async function atomicInstallArtifact(root, target, source, terminalRoot, options, provenance) {
  const absoluteRoot = path.resolve(root)
  const absoluteTarget = path.resolve(target)
  const parentPath = path.dirname(absoluteTarget)
  await ensureBoundDirectory(absoluteRoot, parentPath, 0o755)
  await assertRealDirectory(absoluteRoot, parentPath)
  await assertNoSymlinkPath(absoluteRoot, absoluteTarget)
  const parentHandle = await open(parentPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
  const terminalHandle = await open(terminalRoot, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
  let current
  try {
    const parentStat = await parentHandle.stat()
    const terminalStat = await terminalHandle.stat()
    if (!parentStat.isDirectory()) {
      throw new Error(`Managed artifact parent identity is unsafe: ${parentPath}`)
    }
    try {
      current = await readNoFollowSnapshot(absoluteTarget)
    } catch (error) {
      if (!error || typeof error !== 'object' || error.code !== 'ENOENT') throw error
    }
    if (current?.source === source) return
    const temporaryName = `.trada-manifest-${path.basename(absoluteTarget)}-${randomBytes(8).toString('hex')}.tmp`
    const expected = current
      ? [current.dev, current.ino, current.digest]
      : ['missing', 'missing', 'missing']
    const nextDigest = sha256(source)
    const terminalName = terminalArtifactName(provenance, current?.digest ?? nextDigest, 'old', 'old')
    await options.testHooks?.onBoundary?.('artifact:after-snapshot-before-exchange', { target: absoluteTarget })
    const hookRoot = current && options.testHooks?.onBoundary
      ? await mkdtemp(path.join(os.tmpdir(), 'trada-manifest-exchange-hook-'))
      : undefined
    const pausePath = hookRoot ? path.join(hookRoot, 'paused') : '-'
    const resumePath = hookRoot ? path.join(hookRoot, 'resume') : '-'
    let stderr = ''
    const childResult = new Promise((resolve, reject) => {
      const child = spawn(resolvePythonExecutable(), [
        '-c',
        atomicInstallProgram,
        path.basename(absoluteTarget),
        temporaryName,
        terminalName,
        String(parentStat.dev),
        String(parentStat.ino),
        String(terminalStat.dev),
        String(terminalStat.ino),
        ...expected,
        nextDigest,
        pausePath,
        resumePath,
      ], {
        stdio: ['pipe', 'ignore', 'pipe', parentHandle.fd, terminalHandle.fd],
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk) => { stderr += chunk })
      child.stdin.on('error', () => undefined)
      child.once('error', reject)
      child.once('close', (status, signal) => resolve({ status, signal }))
      child.stdin.end(source)
    })
    if (hookRoot) {
      try {
        for (let attempt = 0; attempt < 2000; attempt += 1) {
          if (await optionalLstat(pausePath)) break
          if (attempt === 1999) throw new Error('Atomic manifest exchange hook did not pause')
          await delay(5)
        }
        await options.testHooks.onBoundary('artifact:after-exchange-before-verify', { target: absoluteTarget })
        await writeFile(resumePath, 'resume\n', { flag: 'wx' })
      } catch (error) {
        await writeFile(resumePath, 'resume after hook failure\n', { flag: 'wx' }).catch(() => undefined)
        await childResult.catch(() => undefined)
        throw error
      }
    }
    const result = await childResult
    if (hookRoot) await rm(hookRoot, { recursive: true, force: true })
    if (result.status !== 0) {
      throw new Error(`Atomic manifest artifact installation failed (status=${result.status}, signal=${result.signal ?? 'none'}${stderr.trim() ? `, stderr=${stderr.trim()}` : ''})`)
    }
  } finally {
    await Promise.all([parentHandle.close(), terminalHandle.close()])
  }
  await assertNoSymlinkPath(absoluteRoot, absoluteTarget)
  const installed = await readNoFollowSnapshot(absoluteTarget)
  if (installed.source !== source) throw new Error(`Atomic manifest artifact verification failed: ${absoluteTarget}`)
}

async function atomicRetireArtifact(root, target, terminalRoot, options, provenance) {
  const absoluteRoot = path.resolve(root)
  const absoluteTarget = path.resolve(target)
  const parentPath = path.dirname(absoluteTarget)
  await assertRealDirectory(absoluteRoot, parentPath)
  await assertNoSymlinkPath(absoluteRoot, absoluteTarget)
  const parentHandle = await open(parentPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
  const terminalHandle = await open(terminalRoot, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
  try {
    const [parentStat, terminalStat, current] = await Promise.all([
      parentHandle.stat(),
      terminalHandle.stat(),
      readNoFollowSnapshot(absoluteTarget),
    ])
    if (!parentStat.isDirectory() || !terminalStat.isDirectory()) {
      throw new Error(`Superseded manifest artifact parent identity is unsafe: ${parentPath}`)
    }
    const terminalName = terminalArtifactName(provenance, current.digest, 'retired', 'superseded')
    await options.testHooks?.onBoundary?.('artifact-retirement:after-snapshot-before-quarantine', {
      target: absoluteTarget,
    })
    let stderr = ''
    const result = await new Promise((resolve, reject) => {
      const child = spawn(resolvePythonExecutable(), [
        '-c',
        atomicRetireProgram,
        path.basename(absoluteTarget),
        terminalName,
        String(parentStat.dev),
        String(parentStat.ino),
        String(terminalStat.dev),
        String(terminalStat.ino),
        current.dev,
        current.ino,
        current.digest,
      ], {
        stdio: ['ignore', 'ignore', 'pipe', parentHandle.fd, terminalHandle.fd],
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk) => { stderr += chunk })
      child.once('error', reject)
      child.once('close', (status, signal) => resolve({ status, signal }))
    })
    if (result.status !== 0) {
      throw new Error(`Atomic manifest artifact retirement failed (status=${result.status}, signal=${result.signal ?? 'none'}${stderr.trim() ? `, stderr=${stderr.trim()}` : ''})`)
    }
  } finally {
    await Promise.all([parentHandle.close(), terminalHandle.close()])
  }
  if (await optionalLstat(absoluteTarget)) {
    throw new Error(`Superseded manifest artifact remained live after retirement: ${absoluteTarget}`)
  }
}

async function optionalRead(file) {
  try {
    return (await readNoFollowSnapshot(file)).source
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return undefined
    throw error
  }
}

async function listTypeScriptSources(root, relativeRoot = '') {
  const directory = path.join(root, relativeRoot)
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const relativePath = path.posix.join(relativeRoot, entry.name)
    if (entry.isDirectory()) {
      files.push(...await listTypeScriptSources(root, relativePath))
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      files.push(relativePath)
    } else if (!entry.isFile()) {
      throw new Error(`TypeScript source tree contains a symbolic link or unsupported entry: ${relativePath}`)
    }
  }
  return files.sort()
}

async function listManagedDistArtifacts(root, relativeRoot = '') {
  let entries
  try {
    entries = await readdir(path.join(root, relativeRoot), { withFileTypes: true })
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return []
    throw error
  }

  const files = []
  for (const entry of entries) {
    const relativePath = path.posix.join(relativeRoot, entry.name)
    if (entry.isDirectory()) {
      files.push(...await listManagedDistArtifacts(root, relativePath))
    } else if (entry.isFile() && (entry.name.endsWith('.js') || entry.name.endsWith('.d.ts'))) {
      files.push(path.posix.join('dist', relativePath))
    } else if (!entry.isFile()) {
      throw new Error(`Managed dist tree contains a symbolic link or unsupported entry: ${relativePath}`)
    }
  }
  return files.sort()
}

async function runTypeScriptBuild(packageRoot) {
  await execFileAsync(
    process.execPath,
    [tscPath, '-p', path.join(packageRoot, 'tsconfig.json')],
    { cwd: packageRoot, maxBuffer: 10 * 1024 * 1024 },
  )
}

async function expectedConsumerArtifacts(packageRoot, expectedGenerated) {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-app-manifest-emit-'))
  try {
    await assertNoSymlinkPath(packageRoot, path.join(packageRoot, 'src'))
    await assertNoSymlinkPath(packageRoot, path.join(packageRoot, 'tsconfig.json'))
    await assertTreeContainsOnlyRealFiles(path.join(packageRoot, 'src'), 'Shared manifest source tree')
    await Promise.all([
      cp(path.join(packageRoot, 'src'), path.join(temporaryRoot, 'src'), {
        recursive: true,
        dereference: false,
        verbatimSymlinks: true,
      }),
      cp(path.join(packageRoot, 'tsconfig.json'), path.join(temporaryRoot, 'tsconfig.json'), {
        dereference: false,
        verbatimSymlinks: true,
      }),
    ])
    await assertTreeContainsOnlyRealFiles(temporaryRoot, 'Private shared manifest build')
    await writeFile(path.join(temporaryRoot, 'src', 'appManifest.generated.ts'), expectedGenerated)
    await runTypeScriptBuild(temporaryRoot)

    const consumerSources = await listTypeScriptSources(path.join(temporaryRoot, 'src'))
    const artifacts = new Map()
    for (const sourceFile of consumerSources) {
      const stem = sourceFile.slice(0, -3)
      for (const extension of ['.js', '.d.ts']) {
        const relativePath = path.posix.join('dist', `${stem}${extension}`)
        artifacts.set(relativePath, await readFile(path.join(temporaryRoot, relativePath), 'utf8'))
      }
    }
    return artifacts
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
}

async function validateGeneratedContractBuild(contractsRoot, expectedGenerated) {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-contract-manifest-emit-'))
  try {
    await assertNoSymlinkPath(contractsRoot, path.join(contractsRoot, 'src'))
    await assertNoSymlinkPath(contractsRoot, path.join(contractsRoot, 'tsconfig.json'))
    await assertTreeContainsOnlyRealFiles(path.join(contractsRoot, 'src'), 'Contracts manifest source tree')
    await Promise.all([
      cp(path.join(contractsRoot, 'src'), path.join(temporaryRoot, 'src'), {
        recursive: true,
        dereference: false,
        verbatimSymlinks: true,
      }),
      cp(path.join(contractsRoot, 'tsconfig.json'), path.join(temporaryRoot, 'tsconfig.json'), {
        dereference: false,
        verbatimSymlinks: true,
      }),
    ])
    await assertTreeContainsOnlyRealFiles(temporaryRoot, 'Private contracts manifest build')
    await writeFile(path.join(temporaryRoot, 'src', 'appManifest.generated.ts'), expectedGenerated)
    await runTypeScriptBuild(temporaryRoot)
    const artifacts = new Map()
    for (const relativePath of await listManagedDistArtifacts(path.join(temporaryRoot, 'dist'))) {
      artifacts.set(relativePath, await readFile(path.join(temporaryRoot, relativePath), 'utf8'))
    }
    return artifacts
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
}

export function renderGeneratedAppManifest(source) {
  const manifest = JSON.parse(source)
  return [
    '// Generated from app-manifest.json. Do not edit this file directly.',
    `export const RAW_TRADA_APP_MANIFEST = ${JSON.stringify(manifest, null, 2)} as const`,
    '',
  ].join('\n')
}

export function renderGeneratedContractModuleKeys(source) {
  const manifest = JSON.parse(source)
  const moduleKeys = manifest.apps
    .filter((app) => app.grantable === true)
    .map((app) => app.key)
  return [
    '// Generated from trada/foundation/shared/src/app-manifest.json. Do not edit this file directly.',
    `export const TRADA_MODULE_KEY_DTOS = ${JSON.stringify(moduleKeys)} as const`,
    'export type TradaModuleKeyDto = (typeof TRADA_MODULE_KEY_DTOS)[number]',
    '',
  ].join('\n')
}

export async function evaluateAppManifestArtifacts(packageRoot = defaultPackageRoot, options = {}) {
  const paths = artifactPaths(packageRoot)
  const contractsRoot = contractsRootFor(packageRoot, options)
  const includeSharedDist = options.includeSharedDist !== false
  const includeContractsDist = options.includeContractsDist === true
  for (const managedPath of [paths.source, paths.generated]) {
    await assertNoSymlinkPath(packageRoot, managedPath)
  }
  if (contractsRoot) {
    await assertNoSymlinkPath(contractsRoot, path.join(contractsRoot, 'src/appManifest.generated.ts'))
  }
  const source = (await readNoFollowSnapshot(paths.source)).source
  const expectedGenerated = renderGeneratedAppManifest(source)
  const expectedContractGenerated = renderGeneratedContractModuleKeys(source)
  if (includeSharedDist) {
    for (const managedPath of [paths.dist, path.join(packageRoot, 'dist')]) {
      await assertNoSymlinkPath(packageRoot, managedPath)
    }
  }
  if (contractsRoot && includeContractsDist) {
    await assertNoSymlinkPath(contractsRoot, path.join(contractsRoot, 'dist'))
  }
  const [generated, contractGenerated, sharedDistEvaluation, contractDistEvaluation] = await Promise.all([
    optionalRead(paths.generated),
    contractsRoot ? optionalRead(path.join(contractsRoot, 'src', 'appManifest.generated.ts')) : undefined,
    includeSharedDist
      ? Promise.all([
          optionalRead(paths.dist),
          expectedConsumerArtifacts(packageRoot, expectedGenerated),
          listManagedDistArtifacts(path.join(packageRoot, 'dist')),
        ])
      : undefined,
    contractsRoot && includeContractsDist
      ? Promise.all([
          validateGeneratedContractBuild(contractsRoot, expectedContractGenerated),
          listManagedDistArtifacts(path.join(contractsRoot, 'dist')),
        ])
      : undefined,
  ])
  const staleFiles = []
  if (generated !== expectedGenerated) staleFiles.push('src/appManifest.generated.ts')
  if (contractsRoot && contractGenerated !== expectedContractGenerated) {
    staleFiles.push('trada/foundation/contracts/src/appManifest.generated.ts')
  }
  if (sharedDistEvaluation) {
    const [dist, consumerArtifacts, actualArtifacts] = sharedDistEvaluation
    if (dist !== source) staleFiles.push('dist/app-manifest.json')
    for (const [relativePath, expected] of consumerArtifacts) {
      if (await optionalRead(path.join(packageRoot, relativePath)) !== expected) {
        staleFiles.push(relativePath)
      }
    }
    const expectedArtifacts = new Set(consumerArtifacts.keys())
    for (const relativePath of actualArtifacts) {
      if (!expectedArtifacts.has(relativePath)) {
        staleFiles.push(relativePath)
      }
    }
  }
  if (contractsRoot && contractDistEvaluation) {
    const [contractArtifacts, actualContractArtifacts] = contractDistEvaluation
    for (const [relativePath, expected] of contractArtifacts) {
      if (await optionalRead(path.join(contractsRoot, relativePath)) !== expected) {
        staleFiles.push(`trada/foundation/contracts/${relativePath}`)
      }
    }
    const expectedContractArtifacts = new Set(contractArtifacts.keys())
    for (const relativePath of actualContractArtifacts) {
      if (!expectedContractArtifacts.has(relativePath)) {
        staleFiles.push(`trada/foundation/contracts/${relativePath}`)
      }
    }
  }
  return { ok: staleFiles.length === 0, staleFiles: [...new Set(staleFiles)].sort() }
}

async function privateRegenerationPlan(packageRoot, contractsRoot) {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-manifest-regenerate-'))
  const temporaryPackageRoot = path.join(temporaryRoot, 'shared')
  const temporaryContractsRoot = contractsRoot ? path.join(temporaryRoot, 'contracts') : undefined
  try {
    await assertNoSymlinkPath(packageRoot, path.join(packageRoot, 'src'))
    await assertNoSymlinkPath(packageRoot, path.join(packageRoot, 'tsconfig.json'))
    await assertTreeContainsOnlyRealFiles(path.join(packageRoot, 'src'), 'Shared manifest source tree')
    const sourceSnapshot = await readNoFollowSnapshot(path.join(packageRoot, 'src/app-manifest.json'))
    await Promise.all([
      cp(path.join(packageRoot, 'src'), path.join(temporaryPackageRoot, 'src'), {
        recursive: true,
        dereference: false,
        verbatimSymlinks: true,
      }),
      cp(path.join(packageRoot, 'tsconfig.json'), path.join(temporaryPackageRoot, 'tsconfig.json'), {
        dereference: false,
        verbatimSymlinks: true,
      }),
      mkdir(path.join(temporaryPackageRoot, 'dist'), { recursive: true }),
    ])
    if (contractsRoot) {
      await assertNoSymlinkPath(contractsRoot, path.join(contractsRoot, 'src'))
      await assertNoSymlinkPath(contractsRoot, path.join(contractsRoot, 'tsconfig.json'))
      await assertTreeContainsOnlyRealFiles(path.join(contractsRoot, 'src'), 'Contracts manifest source tree')
      await Promise.all([
        cp(path.join(contractsRoot, 'src'), path.join(temporaryContractsRoot, 'src'), {
          recursive: true,
          dereference: false,
          verbatimSymlinks: true,
        }),
        cp(path.join(contractsRoot, 'tsconfig.json'), path.join(temporaryContractsRoot, 'tsconfig.json'), {
          dereference: false,
          verbatimSymlinks: true,
        }),
        mkdir(path.join(temporaryContractsRoot, 'dist'), { recursive: true }),
      ])
    }
    await assertTreeContainsOnlyRealFiles(temporaryRoot, 'Private manifest regeneration tree')
    const source = await readFile(path.join(temporaryPackageRoot, 'src/app-manifest.json'), 'utf8')
    if (source !== sourceSnapshot.source) {
      throw new Error('Manifest source changed while its private build was being prepared')
    }
    await Promise.all([
      writeFile(path.join(temporaryPackageRoot, 'src/appManifest.generated.ts'), renderGeneratedAppManifest(source)),
      writeFile(path.join(temporaryPackageRoot, 'dist/app-manifest.json'), source),
      ...(temporaryContractsRoot
        ? [writeFile(
            path.join(temporaryContractsRoot, 'src/appManifest.generated.ts'),
            renderGeneratedContractModuleKeys(source),
          )]
        : []),
    ])
    // Shared and Contracts write into isolated temp trees; compile them together.
    await Promise.all([
      runTypeScriptBuild(temporaryPackageRoot),
      ...(temporaryContractsRoot ? [runTypeScriptBuild(temporaryContractsRoot)] : []),
    ])

    const staged = [
      [packageRoot, path.join(packageRoot, 'src/appManifest.generated.ts'), path.join(temporaryPackageRoot, 'src/appManifest.generated.ts')],
      [packageRoot, path.join(packageRoot, 'dist/app-manifest.json'), path.join(temporaryPackageRoot, 'dist/app-manifest.json')],
      ...await listManagedDistArtifacts(path.join(temporaryPackageRoot, 'dist')).then((files) => files.map((relativePath) => [
        packageRoot,
        path.join(packageRoot, relativePath),
        path.join(temporaryPackageRoot, relativePath),
      ])),
    ]
    if (temporaryContractsRoot) {
      staged.push(
        [contractsRoot, path.join(contractsRoot, 'src/appManifest.generated.ts'), path.join(temporaryContractsRoot, 'src/appManifest.generated.ts')],
        ...await listManagedDistArtifacts(path.join(temporaryContractsRoot, 'dist')).then((files) => files.map((relativePath) => [
          contractsRoot,
          path.join(contractsRoot, relativePath),
          path.join(temporaryContractsRoot, relativePath),
        ])),
      )
    }
    const unique = new Map()
    for (const [root, target, stagedPath] of staged) {
      unique.set(target, { action: 'publish', root, target, source: await readFile(stagedPath, 'utf8') })
    }
    for (const [root, distRoot] of [
      [packageRoot, path.join(packageRoot, 'dist')],
      ...(contractsRoot ? [[contractsRoot, path.join(contractsRoot, 'dist')]] : []),
    ]) {
      await assertNoSymlinkPath(root, distRoot)
      for (const relativePath of await listManagedDistArtifacts(distRoot)) {
        const target = path.join(root, relativePath)
        if (!unique.has(target)) unique.set(target, { action: 'retire', root, target })
      }
    }
    return {
      sourceSnapshot,
      artifacts: [...unique.values()].sort((left, right) => left.target.localeCompare(right.target)),
    }
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
}

export async function writeAppManifestArtifacts(packageRoot = defaultPackageRoot, options = {}) {
  return regenerateAppManifestArtifacts(packageRoot, options)
}

export async function regenerateAppManifestArtifacts(packageRoot = defaultPackageRoot, options = {}) {
  const contractsRoot = contractsRootFor(packageRoot, options)
  const terminalRoot = await ensurePrivateTerminalRoot(packageRoot, options)
  const plan = await privateRegenerationPlan(packageRoot, contractsRoot)
  const operationId = randomBytes(8).toString('hex')
  await options.testHooks?.onBoundary?.('regeneration:after-private-build-before-publish', {
    source: path.join(packageRoot, 'src/app-manifest.json'),
  })
  const currentSource = await readNoFollowSnapshot(path.join(packageRoot, 'src/app-manifest.json'))
  if (
    currentSource.source !== plan.sourceSnapshot.source ||
    currentSource.digest !== plan.sourceSnapshot.digest ||
    currentSource.dev !== plan.sourceSnapshot.dev ||
    currentSource.ino !== plan.sourceSnapshot.ino
  ) {
    throw new Error('Manifest source changed after private regeneration and before publish')
  }
  for (const artifact of plan.artifacts) {
    const role = path.resolve(artifact.root) === path.resolve(packageRoot)
      ? 'shared'
      : contractsRoot && path.resolve(artifact.root) === path.resolve(contractsRoot)
        ? 'contracts'
        : undefined
    const relativePath = path.relative(artifact.root, artifact.target).split(path.sep).join('/')
    if (!role || relativePath.startsWith('../') || path.isAbsolute(relativePath)) {
      throw new Error(`Manifest artifact lacks package-relative provenance: ${artifact.target}`)
    }
    const provenance = { role, relativePath, operationId }
    if (artifact.action === 'publish') {
      await atomicInstallArtifact(artifact.root, artifact.target, artifact.source, terminalRoot, options, provenance)
    } else {
      await atomicRetireArtifact(artifact.root, artifact.target, terminalRoot, options, provenance)
    }
  }
  const verification = await evaluateAppManifestArtifacts(packageRoot, {
    contractsRoot,
    includeSharedDist: true,
    includeContractsDist: true,
  })
  if (!verification.ok) {
    throw new Error(`Manifest artifacts changed during regeneration: ${verification.staleFiles.join(', ')}`)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--regenerate')) {
    await regenerateAppManifestArtifacts()
  } else if (process.argv.includes('--write')) {
    await writeAppManifestArtifacts()
  } else if (process.argv.includes('--check')) {
    const result = await evaluateAppManifestArtifacts()
    if (!result.ok) {
      console.error(`Stale app manifest artifacts: ${result.staleFiles.join(', ')}`)
      console.error('Run npm run generate:app-manifest from the repository root.')
      process.exitCode = 1
    }
  } else {
    console.error('Use --regenerate, --write, or --check')
    process.exitCode = 2
  }
}
