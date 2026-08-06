#!/usr/bin/env node
import { createHash, randomUUID } from 'node:crypto'
import {
  constants,
  closeSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { Console } from 'node:console'

const logger = new Console({ stdout: process.stdout, stderr: process.stderr })

const BACKUP_FILES = Object.freeze({
  database: 'database.dump',
  attachmentsArchive: 'attachments.tar',
  attachmentsManifest: 'attachments-manifest.json',
})

function sha256(contents) {
  return createHash('sha256').update(contents).digest('hex')
}

function assertRealDirectory(directory, label) {
  const identity = lstatSync(directory, { bigint: true })
  if (!identity.isDirectory() || identity.isSymbolicLink()) {
    throw new Error(`${label} must be a real directory`)
  }
  return identity
}

function readStableRegularFile(filePath, label) {
  const before = lstatSync(filePath, { bigint: true })
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n) {
    throw new Error(`${label} must be one private regular file`)
  }
  const descriptor = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = fstatSync(descriptor, { bigint: true })
    if (
      !opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino ||
      opened.nlink !== 1n
    ) {
      throw new Error(`${label} changed identity while opening`)
    }
    const contents = readFileSync(descriptor)
    const after = fstatSync(descriptor, { bigint: true })
    const finalPath = lstatSync(filePath, { bigint: true })
    for (const identity of [after, finalPath]) {
      if (
        !identity.isFile() || identity.isSymbolicLink() || identity.nlink !== 1n ||
        identity.dev !== opened.dev || identity.ino !== opened.ino ||
        identity.size !== opened.size || identity.mtimeNs !== opened.mtimeNs
      ) {
        throw new Error(`${label} changed while reading`)
      }
    }
    return { contents, sizeBytes: Number(opened.size), sha256: sha256(contents) }
  } finally {
    closeSync(descriptor)
  }
}

function fsyncDirectory(directory) {
  const descriptor = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try {
    fsyncSync(descriptor)
  } finally {
    closeSync(descriptor)
  }
}

function writePrivateJsonAtomic(filePath, value) {
  const directory = path.dirname(filePath)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  assertRealDirectory(directory, 'Manifest parent')
  const temporaryPath = path.join(directory, `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`)
  let descriptor
  try {
    descriptor = openSync(temporaryPath, 'wx', 0o600)
    fchmodSync(descriptor, 0o600)
    writeFileSync(descriptor, `${JSON.stringify(value, null, 2)}\n`)
    fsyncSync(descriptor)
    closeSync(descriptor)
    descriptor = undefined
    renameSync(temporaryPath, filePath)
    fsyncDirectory(directory)
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
    rmSync(temporaryPath, { force: true })
  }
}

export function buildAttachmentInventory(storageDirectory) {
  const sourceIdentity = assertRealDirectory(storageDirectory, 'Richer attachment storage')
  const entries = []

  const visit = (directory, relativeDirectory = '', expectedIdentity) => {
    const directoryIdentity = assertRealDirectory(directory, 'Richer attachment directory')
    if (
      expectedIdentity &&
      (directoryIdentity.dev !== expectedIdentity.dev || directoryIdentity.ino !== expectedIdentity.ino)
    ) {
      throw new Error('Richer attachment directory changed identity during inventory')
    }
    const names = readdirSync(directory).sort()
    for (const name of names) {
      const absolutePath = path.join(directory, name)
      const relativePath = relativeDirectory ? `${relativeDirectory}/${name}` : name
      const identity = lstatSync(absolutePath, { bigint: true })
      if (identity.isSymbolicLink()) {
        throw new Error(`Richer attachment inventory rejects symbolic links: ${relativePath}`)
      }
      if (identity.isDirectory()) {
        visit(absolutePath, relativePath, identity)
        continue
      }
      if (!identity.isFile()) {
        throw new Error(`Richer attachment inventory rejects non-regular files: ${relativePath}`)
      }
      const artifact = readStableRegularFile(absolutePath, `Richer attachment ${relativePath}`)
      entries.push({ path: relativePath, sizeBytes: artifact.sizeBytes, sha256: artifact.sha256 })
    }
    const after = lstatSync(directory, { bigint: true })
    if (
      !after.isDirectory() || after.isSymbolicLink() ||
      after.dev !== directoryIdentity.dev || after.ino !== directoryIdentity.ino ||
      after.mtimeNs !== directoryIdentity.mtimeNs
    ) {
      throw new Error('Richer attachment directory changed during inventory')
    }
  }

  visit(storageDirectory, '', sourceIdentity)
  return { schemaVersion: 1, algorithm: 'sha256', entries }
}

export function hardenRestoredStoragePermissions(storageDirectory) {
  const inventory = buildAttachmentInventory(storageDirectory)

  const visit = (directory, expectedIdentity) => {
    const directoryIdentity = assertRealDirectory(directory, 'Restored Richer attachment directory')
    if (
      expectedIdentity &&
      (directoryIdentity.dev !== expectedIdentity.dev || directoryIdentity.ino !== expectedIdentity.ino)
    ) {
      throw new Error('Restored Richer attachment directory changed identity')
    }

    for (const name of readdirSync(directory)) {
      const absolutePath = path.join(directory, name)
      const identity = lstatSync(absolutePath, { bigint: true })
      if (identity.isSymbolicLink()) {
        throw new Error(`Restored Richer attachment storage rejects symbolic links: ${name}`)
      }
      if (identity.isDirectory()) {
        visit(absolutePath, identity)
        continue
      }
      if (!identity.isFile() || identity.nlink !== 1n) {
        throw new Error(`Restored Richer attachment storage rejects non-private files: ${name}`)
      }

      const descriptor = openSync(absolutePath, constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const opened = fstatSync(descriptor, { bigint: true })
        if (
          !opened.isFile() || opened.nlink !== 1n ||
          opened.dev !== identity.dev || opened.ino !== identity.ino
        ) {
          throw new Error(`Restored Richer attachment changed identity while hardening: ${name}`)
        }
        fchmodSync(descriptor, 0o600)
        fsyncSync(descriptor)
      } finally {
        closeSync(descriptor)
      }
    }

    const descriptor = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    try {
      const opened = fstatSync(descriptor, { bigint: true })
      if (
        !opened.isDirectory() || opened.dev !== directoryIdentity.dev || opened.ino !== directoryIdentity.ino
      ) {
        throw new Error('Restored Richer attachment directory changed identity while hardening')
      }
      fchmodSync(descriptor, 0o700)
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
  }

  visit(storageDirectory)
  return { entryCount: inventory.entries.length }
}

function validateAttachmentInventory(inventory) {
  if (inventory?.schemaVersion !== 1 || inventory?.algorithm !== 'sha256' || !Array.isArray(inventory.entries)) {
    throw new Error('Richer attachment manifest schema is invalid')
  }
  let previousPath = ''
  for (const entry of inventory.entries) {
    if (
      typeof entry?.path !== 'string' || !entry.path || path.isAbsolute(entry.path) ||
      entry.path.split('/').includes('..') || entry.path.includes('\\') ||
      !Number.isSafeInteger(entry.sizeBytes) || entry.sizeBytes < 0 ||
      !/^[a-f0-9]{64}$/.test(entry.sha256) ||
      (previousPath && previousPath >= entry.path)
    ) {
      throw new Error('Richer attachment manifest contains an invalid or unsorted entry')
    }
    previousPath = entry.path
  }
}

export function writeAttachmentInventory(storageDirectory, destination) {
  const inventory = buildAttachmentInventory(storageDirectory)
  writePrivateJsonAtomic(destination, inventory)
  return inventory
}

export function finalizeBackup(directory, backupId) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(backupId ?? '')) {
    throw new Error('Richer backup ID is invalid')
  }
  assertRealDirectory(directory, 'Richer backup directory')
  const attachmentManifestArtifact = readStableRegularFile(
    path.join(directory, BACKUP_FILES.attachmentsManifest),
    'Richer attachment manifest',
  )
  const attachmentInventory = JSON.parse(attachmentManifestArtifact.contents.toString('utf8'))
  validateAttachmentInventory(attachmentInventory)

  const artifacts = Object.fromEntries(Object.entries(BACKUP_FILES).map(([identity, filename]) => {
    const artifact = readStableRegularFile(path.join(directory, filename), `Richer ${identity}`)
    return [identity, { filename, sizeBytes: artifact.sizeBytes, sha256: artifact.sha256 }]
  }))
  const manifest = {
    schemaVersion: 1,
    application: 'richer',
    backupId,
    createdAt: new Date().toISOString(),
    databaseIdentity: 'richer',
    databaseFormat: 'postgresql-custom',
    databaseSnapshot: 'pg-dump-consistent-snapshot',
    attachments: { entryCount: attachmentInventory.entries.length },
    artifacts,
  }
  writePrivateJsonAtomic(path.join(directory, 'backup-manifest.json'), manifest)
  return manifest
}

export function verifyBackup(directory) {
  assertRealDirectory(directory, 'Richer backup directory')
  const manifestArtifact = readStableRegularFile(path.join(directory, 'backup-manifest.json'), 'Richer backup manifest')
  const manifest = JSON.parse(manifestArtifact.contents.toString('utf8'))
  if (
    manifest?.schemaVersion !== 1 || manifest?.application !== 'richer' ||
    manifest?.databaseIdentity !== 'richer' || manifest?.databaseFormat !== 'postgresql-custom' ||
    manifest?.databaseSnapshot !== 'pg-dump-consistent-snapshot' ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(manifest?.backupId ?? '')
  ) {
    throw new Error('Richer backup manifest identity is invalid')
  }
  for (const [identity, filename] of Object.entries(BACKUP_FILES)) {
    const expected = manifest?.artifacts?.[identity]
    if (expected?.filename !== filename || !Number.isSafeInteger(expected?.sizeBytes) || !/^[a-f0-9]{64}$/.test(expected?.sha256 ?? '')) {
      throw new Error(`Richer backup manifest is missing valid ${identity} metadata`)
    }
    const actual = readStableRegularFile(path.join(directory, filename), `Richer ${identity}`)
    if (actual.sizeBytes !== expected.sizeBytes || actual.sha256 !== expected.sha256) {
      throw new Error(`Richer backup ${identity} checksum mismatch`)
    }
  }
  const inventory = JSON.parse(readFileSync(path.join(directory, BACKUP_FILES.attachmentsManifest), 'utf8'))
  validateAttachmentInventory(inventory)
  if (manifest.attachments?.entryCount !== inventory.entries.length) {
    throw new Error('Richer backup attachment count mismatch')
  }
  return manifest
}

function parseOptions(values) {
  const options = {}
  for (let index = 0; index < values.length; index += 2) {
    const key = values[index]
    const value = values[index + 1]
    if (!key?.startsWith('--') || value === undefined) throw new Error('Options must be --key value pairs')
    options[key.slice(2)] = value
  }
  return options
}

async function main() {
  const [mode, ...values] = process.argv.slice(2)
  const options = parseOptions(values)
  if (mode === 'inventory') {
    logger.log(JSON.stringify(writeAttachmentInventory(options.storage, options.output)))
    return
  }
  if (mode === 'finalize') {
    logger.log(JSON.stringify(finalizeBackup(options.directory, options['backup-id'])))
    return
  }
  if (mode === 'verify') {
    logger.log(JSON.stringify(verifyBackup(options.directory)))
    return
  }
  if (mode === 'verify-storage') {
    const expected = JSON.parse(readFileSync(options.manifest, 'utf8'))
    validateAttachmentInventory(expected)
    const actual = buildAttachmentInventory(options.storage)
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error('Restored Richer attachments do not match the backup manifest')
    }
    logger.log(JSON.stringify({ entryCount: actual.entries.length }))
    return
  }
  if (mode === 'harden-storage') {
    logger.log(JSON.stringify(hardenRestoredStoragePermissions(options.storage)))
    return
  }
  throw new Error('Usage: backup-manifest.mjs <inventory|finalize|verify|verify-storage|harden-storage> [--key value ...]')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    logger.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
