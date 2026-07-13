import crypto from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import {
  link,
  lstat,
  mkdir,
  open,
  rename,
  unlink,
  type FileHandle,
} from 'node:fs/promises'
import path from 'node:path'

type BackupFileHandle = Pick<
  FileHandle,
  'chmod' | 'close' | 'readFile' | 'stat' | 'sync' | 'writeFile'
>

export type PrivateBackupFileIo = {
  link: (existingPath: string, newPath: string) => Promise<void>
  lstat: (candidate: string) => Promise<Stats>
  mkdir: (directory: string, options: { recursive: true; mode: number }) => Promise<unknown>
  open: (candidate: string, flags: string | number, mode?: number) => Promise<BackupFileHandle>
  rename: (oldPath: string, newPath: string) => Promise<void>
  unlink: (candidate: string) => Promise<void>
}

type PrivateBackupFileOptions = {
  io?: PrivateBackupFileIo
}

export class BackupArtifactValidationError extends Error {}

export type VerifiedPrivateBackupFileInput = {
  directory: string
  fileName: string
  filePath: string
  expectedChecksum: string
  expectedSize: number
}

const defaultIo: PrivateBackupFileIo = {
  link,
  lstat,
  mkdir,
  open: async (candidate, flags, mode) => open(candidate, flags, mode),
  rename,
  unlink,
}

const directoryOpenFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
const exclusivePrivateFileFlags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW
const readOnlyNoFollowFlags = constants.O_RDONLY | constants.O_NOFOLLOW

function isFileSystemError(error: unknown, code: string) {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === code)
}

export function isMissingBackupArtifactError(error: unknown) {
  return isFileSystemError(error, 'ENOENT')
}

function combineErrors(primary: unknown, cleanupErrors: unknown[], message: string): unknown {
  if (cleanupErrors.length === 0) return primary
  return new AggregateError([primary, ...cleanupErrors], message)
}

function sameIdentity(left: Stats, right: Stats) {
  return left.dev === right.dev && left.ino === right.ino
}

function sameFileSnapshot(left: Stats, right: Stats) {
  return sameIdentity(left, right) &&
    left.nlink === right.nlink &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs
}

function assertSinglePrivateFileLink(...stats: Stats[]) {
  if (stats.some((entry) => entry.nlink !== 1)) {
    throw new Error('Private backup artifact must have exactly one hard link')
  }
  if (stats.some((entry) => (entry.mode & 0o777) !== 0o600)) {
    throw new Error('Private backup artifact mode must be exactly 0600')
  }
}

function assertDirectoryStats(descriptorStats: Stats, pathStats: Stats) {
  if (
    !descriptorStats.isDirectory() ||
    pathStats.isSymbolicLink() ||
    !pathStats.isDirectory() ||
    !sameIdentity(descriptorStats, pathStats)
  ) {
    throw new Error('Backup directory changed identity or is a symlink/special file')
  }
}

async function assertDirectoryStable(
  directory: string,
  descriptor: BackupFileHandle,
  io: PrivateBackupFileIo,
) {
  const [descriptorStats, pathStats] = await Promise.all([
    descriptor.stat(),
    io.lstat(directory),
  ])
  assertDirectoryStats(descriptorStats, pathStats)
}

async function closePreservingError(
  descriptor: BackupFileHandle | null,
  cleanupErrors: unknown[],
) {
  if (!descriptor) return
  try {
    await descriptor.close()
  } catch (error) {
    cleanupErrors.push(error)
  }
}

async function openPrivateBackupDirectory(
  directory: string,
  io: PrivateBackupFileIo,
): Promise<BackupFileHandle> {
  await io.mkdir(directory, { recursive: true, mode: 0o700 })
  let descriptor: BackupFileHandle
  try {
    descriptor = await io.open(directory, directoryOpenFlags)
  } catch (error) {
    throw new Error('Backup path must be a regular directory, not a symlink or special file', { cause: error })
  }

  try {
    await assertDirectoryStable(directory, descriptor, io)
    await descriptor.chmod(0o700)
    await descriptor.sync()
    await assertDirectoryStable(directory, descriptor, io)
    return descriptor
  } catch (error) {
    const cleanupErrors: unknown[] = []
    await closePreservingError(descriptor, cleanupErrors)
    throw combineErrors(error, cleanupErrors, 'Failed to prepare the private backup directory')
  }
}

export async function ensurePrivateBackupDirectory(
  directory: string,
  options: PrivateBackupFileOptions = {},
) {
  const descriptor = await openPrivateBackupDirectory(directory, options.io ?? defaultIo)
  await descriptor.close()
}

async function bestEffortUnlink(
  candidate: string,
  io: PrivateBackupFileIo,
  cleanupErrors: unknown[],
) {
  try {
    await io.unlink(candidate)
  } catch (error) {
    if (!isMissingBackupArtifactError(error)) cleanupErrors.push(error)
  }
}

/**
 * Writes and fsyncs a private temporary file before atomically publishing it
 * with a no-replace hard link. Any error after publication rolls that final
 * link back and fsyncs the directory before the error is reported.
 */
export async function writePrivateBackupFileAtomic(
  filePath: string,
  contents: string | Uint8Array,
  options: PrivateBackupFileOptions = {},
) {
  const io = options.io ?? defaultIo
  const directory = path.dirname(filePath)
  const directoryDescriptor = await openPrivateBackupDirectory(directory, io)
  const temporaryPath = path.join(
    directory,
    `.${path.basename(filePath)}.tmp-${process.pid}-${crypto.randomUUID()}`,
  )
  let temporaryDescriptor: BackupFileHandle | null = null
  let temporaryFileExists = false
  let finalFilePublished = false
  let primaryError: unknown = null

  try {
    await assertDirectoryStable(directory, directoryDescriptor, io)
    temporaryDescriptor = await io.open(temporaryPath, exclusivePrivateFileFlags, 0o600)
    temporaryFileExists = true
    await assertDirectoryStable(directory, directoryDescriptor, io)
    const temporaryStats = await temporaryDescriptor.stat()
    if (!temporaryStats.isFile()) {
      throw new Error('Backup temporary artifact must be a regular file')
    }
    await temporaryDescriptor.writeFile(contents)
    await temporaryDescriptor.sync()
    await temporaryDescriptor.chmod(0o600)
    await temporaryDescriptor.close()
    temporaryDescriptor = null

    await assertDirectoryStable(directory, directoryDescriptor, io)
    await io.link(temporaryPath, filePath)
    finalFilePublished = true
    await assertDirectoryStable(directory, directoryDescriptor, io)
    await io.unlink(temporaryPath)
    temporaryFileExists = false
    const publishedStats = await io.lstat(filePath)
    if (
      publishedStats.isSymbolicLink() ||
      !publishedStats.isFile() ||
      !sameIdentity(temporaryStats, publishedStats)
    ) {
      throw new Error('Published backup artifact changed identity or is not a regular file')
    }
    assertSinglePrivateFileLink(publishedStats)
    await directoryDescriptor.sync()
    await assertDirectoryStable(directory, directoryDescriptor, io)
  } catch (error) {
    const cleanupErrors: unknown[] = []
    await closePreservingError(temporaryDescriptor, cleanupErrors)
    temporaryDescriptor = null
    if (finalFilePublished) {
      await bestEffortUnlink(filePath, io, cleanupErrors)
    }
    if (temporaryFileExists) {
      await bestEffortUnlink(temporaryPath, io, cleanupErrors)
    }
    try {
      await directoryDescriptor.sync()
    } catch (syncError) {
      cleanupErrors.push(syncError)
    }
    primaryError = combineErrors(error, cleanupErrors, 'Private backup publication and rollback failed')
  }

  const closeErrors: unknown[] = []
  await closePreservingError(directoryDescriptor, closeErrors)
  if (primaryError !== null) {
    throw combineErrors(primaryError, closeErrors, 'Private backup publication failed while closing resources')
  }
  if (closeErrors.length > 0) {
    const rollbackErrors: unknown[] = []
    if (finalFilePublished) await bestEffortUnlink(filePath, io, rollbackErrors)
    if (temporaryFileExists) await bestEffortUnlink(temporaryPath, io, rollbackErrors)
    let rollbackDirectoryDescriptor: BackupFileHandle | null = null
    try {
      rollbackDirectoryDescriptor = await openPrivateBackupDirectory(directory, io)
      await rollbackDirectoryDescriptor.sync()
    } catch (rollbackError) {
      rollbackErrors.push(rollbackError)
    }
    await closePreservingError(rollbackDirectoryDescriptor, rollbackErrors)
    throw new AggregateError(
      [...closeErrors, ...rollbackErrors],
      'Private backup publication directory close failed and the final artifact was rolled back',
    )
  }
}

export function validatePrivateBackupFileLocation(input: VerifiedPrivateBackupFileInput) {
  const directory = path.resolve(input.directory)
  const filePath = path.resolve(input.filePath)
  if (
    path.basename(input.fileName) !== input.fileName ||
    path.dirname(filePath) !== directory ||
    path.basename(filePath) !== input.fileName
  ) {
    throw new BackupArtifactValidationError('Backup artifact location is outside the configured backup directory')
  }
  if (!Number.isSafeInteger(input.expectedSize) || input.expectedSize < 0) {
    throw new BackupArtifactValidationError('Backup artifact expected size is invalid')
  }
  if (!/^[a-f0-9]{64}$/i.test(input.expectedChecksum)) {
    throw new BackupArtifactValidationError('Backup artifact expected checksum is invalid')
  }
  return { directory, filePath }
}

type OpenVerifiedArtifact = {
  body: string
  descriptor: BackupFileHandle
  directory: string
  directoryDescriptor: BackupFileHandle
  filePath: string
  fileStats: Stats
  io: PrivateBackupFileIo
}

async function openVerifiedPrivateBackupFile(
  input: VerifiedPrivateBackupFileInput,
  options: PrivateBackupFileOptions,
): Promise<OpenVerifiedArtifact> {
  const io = options.io ?? defaultIo
  const { directory, filePath } = validatePrivateBackupFileLocation(input)
  const directoryDescriptor = await openPrivateBackupDirectory(directory, io)
  let descriptor: BackupFileHandle | null = null
  try {
    await assertDirectoryStable(directory, directoryDescriptor, io)
    descriptor = await io.open(filePath, readOnlyNoFollowFlags)
    const [fileStats, pathStats] = await Promise.all([descriptor.stat(), io.lstat(filePath)])
    if (
      !fileStats.isFile() ||
      pathStats.isSymbolicLink() ||
      !pathStats.isFile() ||
      !sameIdentity(fileStats, pathStats)
    ) {
      throw new Error('Backup artifact must be a stable regular file, not a symlink or special file')
    }
    assertSinglePrivateFileLink(fileStats, pathStats)
    if (fileStats.size !== input.expectedSize) {
      throw new BackupArtifactValidationError('Backup artifact size integrity check failed')
    }

    const body = await descriptor.readFile({ encoding: 'utf8' })
    const [afterDescriptorStats, afterPathStats] = await Promise.all([
      descriptor.stat(),
      io.lstat(filePath),
    ])
    if (
      afterPathStats.isSymbolicLink() ||
      !afterPathStats.isFile() ||
      !sameFileSnapshot(fileStats, afterDescriptorStats) ||
      !sameIdentity(afterDescriptorStats, afterPathStats)
    ) {
      throw new Error('Backup artifact identity changed or was replaced while reading')
    }
    assertSinglePrivateFileLink(afterDescriptorStats, afterPathStats)
    await assertDirectoryStable(directory, directoryDescriptor, io)
    const checksum = crypto.createHash('sha256').update(body).digest('hex')
    if (!crypto.timingSafeEqual(Buffer.from(checksum, 'hex'), Buffer.from(input.expectedChecksum, 'hex'))) {
      throw new BackupArtifactValidationError('Backup artifact checksum integrity check failed')
    }
    return {
      body,
      descriptor,
      directory,
      directoryDescriptor,
      filePath,
      fileStats: afterDescriptorStats,
      io,
    }
  } catch (error) {
    const cleanupErrors: unknown[] = []
    await closePreservingError(descriptor, cleanupErrors)
    await closePreservingError(directoryDescriptor, cleanupErrors)
    throw combineErrors(error, cleanupErrors, 'Verified backup artifact read failed')
  }
}

async function closeVerifiedArtifact(artifact: OpenVerifiedArtifact, primaryError: unknown = null) {
  const cleanupErrors: unknown[] = []
  await closePreservingError(artifact.descriptor, cleanupErrors)
  await closePreservingError(artifact.directoryDescriptor, cleanupErrors)
  if (primaryError !== null) {
    throw combineErrors(primaryError, cleanupErrors, 'Verified backup artifact operation failed')
  }
  if (cleanupErrors.length > 0) {
    throw new AggregateError(cleanupErrors, 'Verified backup artifact handles failed to close')
  }
}

export async function readVerifiedPrivateBackupFile(
  input: VerifiedPrivateBackupFileInput,
  options: PrivateBackupFileOptions = {},
) {
  const artifact = await openVerifiedPrivateBackupFile(input, options)
  await closeVerifiedArtifact(artifact)
  return artifact.body
}

/**
 * Re-verifies an artifact, moves it to a same-directory quarantine name, then
 * unlinks only after the moved entry is proven to be the already-open inode.
 */
export async function deleteVerifiedPrivateBackupFile(
  input: VerifiedPrivateBackupFileInput,
  options: PrivateBackupFileOptions = {},
): Promise<
  | 'deleted'
  | 'missing'
  | 'deleted_with_durability_warning'
  | 'post_delete_identity_uncertain'
> {
  let artifact: OpenVerifiedArtifact
  try {
    artifact = await openVerifiedPrivateBackupFile(input, options)
  } catch (error) {
    if (isMissingBackupArtifactError(error)) return 'missing'
    throw error
  }

  const quarantinePath = path.join(
    artifact.directory,
    `.${path.basename(artifact.filePath)}.delete-${process.pid}-${crypto.randomUUID()}`,
  )
  let quarantined = false
  let physicallyDeleted = false
  let postDeleteIdentityUncertain = false
  try {
    await assertDirectoryStable(artifact.directory, artifact.directoryDescriptor, artifact.io)
    const currentPathStats = await artifact.io.lstat(artifact.filePath)
    if (!sameIdentity(artifact.fileStats, currentPathStats) || currentPathStats.isSymbolicLink()) {
      throw new Error('Backup artifact identity changed before deletion')
    }
    assertSinglePrivateFileLink(currentPathStats)
    await artifact.io.rename(artifact.filePath, quarantinePath)
    quarantined = true
    await assertDirectoryStable(artifact.directory, artifact.directoryDescriptor, artifact.io)
    const quarantineStats = await artifact.io.lstat(quarantinePath)
    if (!quarantineStats.isFile() || !sameIdentity(artifact.fileStats, quarantineStats)) {
      throw new Error('Backup artifact identity changed during deletion quarantine')
    }
    assertSinglePrivateFileLink(quarantineStats)
    await artifact.io.unlink(quarantinePath)
    const unlinkedStats = await artifact.descriptor.stat()
    if (
      !unlinkedStats.isFile() ||
      !sameIdentity(artifact.fileStats, unlinkedStats) ||
      unlinkedStats.nlink !== 0 ||
      (unlinkedStats.mode & 0o777) !== 0o600
    ) {
      throw new Error('Backup artifact deletion integrity check failed: original inode is still linked')
    }
    quarantined = false
    physicallyDeleted = true
    await artifact.directoryDescriptor.sync()
    await assertDirectoryStable(artifact.directory, artifact.directoryDescriptor, artifact.io)
    try {
      await artifact.io.lstat(artifact.filePath)
      postDeleteIdentityUncertain = true
    } catch (pathError) {
      if (!isMissingBackupArtifactError(pathError)) {
        postDeleteIdentityUncertain = true
      }
    }
    await closeVerifiedArtifact(artifact)
    return postDeleteIdentityUncertain ? 'post_delete_identity_uncertain' : 'deleted'
  } catch (error) {
    const cleanupErrors: unknown[] = []
    if (physicallyDeleted) {
      try {
        await artifact.directoryDescriptor.sync()
      } catch (syncError) {
        cleanupErrors.push(syncError)
      }
      await closePreservingError(artifact.descriptor, cleanupErrors)
      await closePreservingError(artifact.directoryDescriptor, cleanupErrors)
      return postDeleteIdentityUncertain
        ? 'post_delete_identity_uncertain'
        : 'deleted_with_durability_warning'
    }
    if (quarantined) {
      try {
        await artifact.io.lstat(artifact.filePath)
        cleanupErrors.push(new Error('Cannot restore quarantined backup because its original path is occupied'))
      } catch (pathError) {
        if (isMissingBackupArtifactError(pathError)) {
          try {
            await artifact.io.rename(quarantinePath, artifact.filePath)
          } catch (restoreError) {
            cleanupErrors.push(restoreError)
          }
        } else {
          cleanupErrors.push(pathError)
        }
      }
    }
    try {
      await artifact.directoryDescriptor.sync()
    } catch (syncError) {
      cleanupErrors.push(syncError)
    }
    let combined = combineErrors(error, cleanupErrors, 'Verified backup artifact deletion rollback failed')
    try {
      await closeVerifiedArtifact(artifact, combined)
    } catch (closeError) {
      combined = closeError
    }
    throw combined
  }
}
