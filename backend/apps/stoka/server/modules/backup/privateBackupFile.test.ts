import crypto from 'node:crypto'
import {
  access,
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { rm } from 'node:fs/promises'
import {
  deleteVerifiedPrivateBackupFile,
  ensurePrivateBackupDirectory,
  readVerifiedPrivateBackupFile,
  writePrivateBackupFileAtomic,
} from './privateBackupFile.js'

const temporaryRoots: string[] = []

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((directory) => rm(directory, {
    force: true,
    recursive: true,
  })))
})

async function temporaryRoot() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'trada-stoka-backup-'))
  temporaryRoots.push(directory)
  return directory
}

const realIo = { chmod, link, lstat, mkdir, open, rename, unlink }

function sha256(body: string) {
  return crypto.createHash('sha256').update(body).digest('hex')
}

describe('private backup files', () => {
  it('publishes a complete 0600 file inside an exact 0700 directory', async () => {
    const root = await temporaryRoot()
    const directory = path.join(root, 'backups')
    const filePath = path.join(directory, 'manual.json')

    await writePrivateBackupFileAtomic(filePath, '{"ok":true}')

    expect(await readFile(filePath, 'utf8')).toBe('{"ok":true}')
    expect((await stat(directory)).mode & 0o777).toBe(0o700)
    expect((await stat(filePath)).mode & 0o777).toBe(0o600)
    expect((await readdir(directory)).filter((name) => name.includes('.tmp-'))).toEqual([])
  })

  it('rejects a backup artifact that has an unexpected extra hard link', async () => {
    const root = await temporaryRoot()
    const directory = path.join(root, 'backups')
    const filePath = path.join(directory, 'manual.json')
    const extraPath = path.join(root, 'unexpected-hardlink.json')
    const body = '{"private":true}'

    await writePrivateBackupFileAtomic(filePath, body)
    await link(filePath, extraPath)
    const input = {
      directory,
      fileName: path.basename(filePath),
      filePath,
      expectedChecksum: sha256(body),
      expectedSize: Buffer.byteLength(body),
    }

    await expect(readVerifiedPrivateBackupFile(input)).rejects.toThrow(/hard link|link count/i)
    await expect(deleteVerifiedPrivateBackupFile(input)).rejects.toThrow(/hard link|link count/i)
    await expect(readFile(filePath, 'utf8')).resolves.toBe(body)
    await expect(readFile(extraPath, 'utf8')).resolves.toBe(body)
  })

  it('tightens an existing backup directory before writing', async () => {
    const root = await temporaryRoot()
    const directory = path.join(root, 'backups')
    await ensurePrivateBackupDirectory(directory)
    await (await import('node:fs/promises')).chmod(directory, 0o755)

    await writePrivateBackupFileAtomic(path.join(directory, 'automatic.json'), 'complete')

    expect((await stat(directory)).mode & 0o777).toBe(0o700)
  })

  it('rejects a symlink backup directory instead of following it', async () => {
    const root = await temporaryRoot()
    const target = path.join(root, 'target')
    const directory = path.join(root, 'backups')
    await (await import('node:fs/promises')).mkdir(target)
    await symlink(target, directory)

    await expect(writePrivateBackupFileAtomic(path.join(directory, 'manual.json'), 'secret'))
      .rejects.toThrow(/regular directory/i)
    await expect(readdir(target)).resolves.toEqual([])
  })

  it('does not overwrite an existing backup or leave a temporary file', async () => {
    const root = await temporaryRoot()
    const directory = path.join(root, 'backups')
    await ensurePrivateBackupDirectory(directory)
    const filePath = path.join(directory, 'manual.json')
    await writeFile(filePath, 'original', { mode: 0o600 })

    await expect(writePrivateBackupFileAtomic(filePath, 'replacement')).rejects.toMatchObject({ code: 'EEXIST' })

    expect(await readFile(filePath, 'utf8')).toBe('original')
    expect((await readdir(directory)).filter((name) => name.includes('.tmp-'))).toEqual([])
  })

  it('rolls back a published final file when removing the temporary hard link fails', async () => {
    const root = await temporaryRoot()
    const directory = path.join(root, 'backups')
    const filePath = path.join(directory, 'manual.json')
    const unlinkFailure = Object.assign(new Error('simulated temporary unlink failure'), { code: 'EIO' })
    let failedOnce = false
    const io = {
      ...realIo,
      async unlink(candidate: string) {
        if (!failedOnce && path.basename(candidate).includes('.tmp-')) {
          failedOnce = true
          throw unlinkFailure
        }
        return unlink(candidate)
      },
    }
    const writerWithIo = writePrivateBackupFileAtomic as unknown as (
      target: string,
      contents: string,
      options: { io: typeof io },
    ) => Promise<void>

    await expect(writerWithIo(filePath, 'complete', { io })).rejects.toBe(unlinkFailure)

    await expect(access(filePath)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await readdir(directory)).filter((name) => name.includes('.tmp-'))).toEqual([])
  })

  it('rolls back a published final file when the publication directory fsync fails', async () => {
    const root = await temporaryRoot()
    const directory = path.join(root, 'backups')
    const filePath = path.join(directory, 'manual.json')
    const syncFailure = Object.assign(new Error('simulated directory fsync failure'), { code: 'EIO' })
    let published = false
    let failedOnce = false
    const io = {
      ...realIo,
      async link(existingPath: string, newPath: string) {
        await link(existingPath, newPath)
        published = true
      },
      async open(candidate: string, flags: string | number, mode?: number) {
        const handle = await open(candidate, flags, mode)
        if (candidate !== directory) return handle
        return {
          chmod: handle.chmod.bind(handle),
          close: handle.close.bind(handle),
          readFile: handle.readFile.bind(handle),
          stat: handle.stat.bind(handle),
          writeFile: handle.writeFile.bind(handle),
          async sync() {
            if (published && !failedOnce) {
              failedOnce = true
              throw syncFailure
            }
            await handle.sync()
          },
        }
      },
    }
    const writerWithIo = writePrivateBackupFileAtomic as unknown as (
      target: string,
      contents: string,
      options: { io: typeof io },
    ) => Promise<void>

    await expect(writerWithIo(filePath, 'complete', { io })).rejects.toBe(syncFailure)

    await expect(access(filePath)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await readdir(directory)).filter((name) => name.includes('.tmp-'))).toEqual([])
  })

  it('preserves the publication error and reports cleanup failures as an AggregateError', async () => {
    const root = await temporaryRoot()
    const directory = path.join(root, 'backups')
    const filePath = path.join(directory, 'manual.json')
    const unlinkFailure = Object.assign(new Error('simulated temporary unlink failure'), { code: 'EIO' })
    const rollbackFailure = Object.assign(new Error('simulated final rollback failure'), { code: 'EACCES' })
    const io = {
      ...realIo,
      async unlink(candidate: string) {
        if (candidate === filePath) throw rollbackFailure
        if (path.basename(candidate).includes('.tmp-')) throw unlinkFailure
        return unlink(candidate)
      },
    }
    const writerWithIo = writePrivateBackupFileAtomic as unknown as (
      target: string,
      contents: string,
      options: { io: typeof io },
    ) => Promise<void>

    const error = await writerWithIo(filePath, 'complete', { io }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(AggregateError)
    expect((error as AggregateError).errors[0]).toBe(unlinkFailure)
    expect((error as AggregateError).errors).toContain(rollbackFailure)
  })

  it('rolls back the final artifact when closing the publication directory fails', async () => {
    const root = await temporaryRoot()
    const directory = path.join(root, 'backups')
    const filePath = path.join(directory, 'manual.json')
    const closeFailure = Object.assign(new Error('simulated directory close failure'), { code: 'EIO' })
    let published = false
    let failedOnce = false
    const io = {
      ...realIo,
      async link(existingPath: string, newPath: string) {
        await link(existingPath, newPath)
        published = true
      },
      async open(candidate: string, flags: string | number, mode?: number) {
        const handle = await open(candidate, flags, mode)
        if (candidate !== directory) return handle
        return {
          chmod: handle.chmod.bind(handle),
          readFile: handle.readFile.bind(handle),
          stat: handle.stat.bind(handle),
          sync: handle.sync.bind(handle),
          writeFile: handle.writeFile.bind(handle),
          async close() {
            await handle.close()
            if (published && !failedOnce) {
              failedOnce = true
              throw closeFailure
            }
          },
        }
      },
    }
    const writerWithIo = writePrivateBackupFileAtomic as unknown as (
      target: string,
      contents: string,
      options: { io: typeof io },
    ) => Promise<void>

    const error = await writerWithIo(filePath, 'complete', { io }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(AggregateError)
    expect((error as AggregateError).errors[0]).toBe(closeFailure)
    await expect(access(filePath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('opens the directory without following a symlink introduced between validation and open', async () => {
    const root = await temporaryRoot()
    const directory = path.join(root, 'backups')
    const movedDirectory = path.join(root, 'moved-backups')
    const attackerDirectory = path.join(root, 'attacker')
    await mkdir(directory)
    await mkdir(attackerDirectory)
    let swapped = false
    const io = {
      ...realIo,
      async open(candidate: string, flags: string | number, mode?: number) {
        if (candidate === directory && !swapped) {
          swapped = true
          await rename(directory, movedDirectory)
          await symlink(attackerDirectory, directory)
        }
        return open(candidate, flags, mode)
      },
    }
    const ensureWithIo = ensurePrivateBackupDirectory as unknown as (
      target: string,
      options: { io: typeof io },
    ) => Promise<void>

    await expect(ensureWithIo(directory, { io })).rejects.toThrow(/directory|symlink/i)
    await expect(readdir(attackerDirectory)).resolves.toEqual([])
  })
})

describe('verified backup reads', () => {
  it.each(['read', 'delete'] as const)(
    'rejects a legacy 0644 artifact during verified %s without changing or removing it',
    async (operation) => {
      const root = await temporaryRoot()
      const directory = path.join(root, 'backups')
      const filePath = path.join(directory, 'legacy.json')
      const body = '{"legacy":true}'
      await mkdir(directory)
      await writeFile(filePath, body)
      await chmod(filePath, 0o644)
      const input = {
        directory,
        fileName: 'legacy.json',
        filePath,
        expectedChecksum: sha256(body),
        expectedSize: Buffer.byteLength(body),
      }

      const action = operation === 'read'
        ? readVerifiedPrivateBackupFile(input)
        : deleteVerifiedPrivateBackupFile(input)

      await expect(action).rejects.toThrow(/private|0600|mode|permission/i)
      await expect(readFile(filePath, 'utf8')).resolves.toBe(body)
      expect((await stat(filePath)).mode & 0o777).toBe(0o644)
    },
  )

  it('rejects a database path outside the configured backup directory', async () => {
    const root = await temporaryRoot()
    const directory = path.join(root, 'backups')
    const outsidePath = path.join(root, 'outside.json')
    const body = '{"safe":true}'
    await mkdir(directory)
    await writeFile(outsidePath, body)

    await expect(readVerifiedPrivateBackupFile({
      directory,
      fileName: 'outside.json',
      filePath: outsidePath,
      expectedChecksum: sha256(body),
      expectedSize: Buffer.byteLength(body),
    })).rejects.toThrow(/outside|directory|location/i)

    await expect(readFile(outsidePath, 'utf8')).resolves.toBe(body)
  })

  it.each(['symlink', 'directory'] as const)('rejects a %s backup artifact', async (kind) => {
    const root = await temporaryRoot()
    const directory = path.join(root, 'backups')
    const outsidePath = path.join(root, 'outside.json')
    const filePath = path.join(directory, 'artifact.json')
    const body = '{"safe":true}'
    await mkdir(directory)
    await writeFile(outsidePath, body)
    if (kind === 'symlink') {
      await symlink(outsidePath, filePath)
    } else {
      await mkdir(filePath)
    }

    await expect(readVerifiedPrivateBackupFile({
      directory,
      fileName: 'artifact.json',
      filePath,
      expectedChecksum: sha256(body),
      expectedSize: Buffer.byteLength(body),
    })).rejects.toThrow(/regular|symlink|artifact/i)
  })

  it.each([
    ['size', Buffer.byteLength('{"safe":true}') + 1, sha256('{"safe":true}')],
    ['checksum', Buffer.byteLength('{"safe":true}'), sha256('{"safe":false}')],
  ] as const)('rejects a backup artifact with a mismatched %s', async (_kind, expectedSize, expectedChecksum) => {
    const root = await temporaryRoot()
    const directory = path.join(root, 'backups')
    const filePath = path.join(directory, 'artifact.json')
    const body = '{"safe":true}'
    await mkdir(directory)
    await writeFile(filePath, body, { mode: 0o600 })

    await expect(readVerifiedPrivateBackupFile({
      directory,
      fileName: 'artifact.json',
      filePath,
      expectedChecksum,
      expectedSize,
    })).rejects.toThrow(/size|checksum|integrity/i)
  })

  it('rejects an artifact replaced while it is being read even when bytes still match', async () => {
    const root = await temporaryRoot()
    const directory = path.join(root, 'backups')
    const filePath = path.join(directory, 'artifact.json')
    const replacementPath = path.join(directory, 'replacement.json')
    const body = '{"safe":true}'
    await mkdir(directory)
    await writeFile(filePath, body, { mode: 0o600 })
    await writeFile(replacementPath, body, { mode: 0o600 })
    let replaced = false
    const io = {
      ...realIo,
      async open(candidate: string, flags: string | number, mode?: number) {
        const handle = await open(candidate, flags, mode)
        if (candidate !== filePath) return handle
        return {
          chmod: handle.chmod.bind(handle),
          close: handle.close.bind(handle),
          stat: handle.stat.bind(handle),
          sync: handle.sync.bind(handle),
          writeFile: handle.writeFile.bind(handle),
          async readFile(options?: Parameters<typeof handle.readFile>[0]) {
            const contents = await handle.readFile(options)
            if (!replaced) {
              replaced = true
              await rename(replacementPath, filePath)
            }
            return contents
          },
        }
      },
    }
    const verifiedReadWithIo = readVerifiedPrivateBackupFile as unknown as (
      input: {
        directory: string
        fileName: string
        filePath: string
        expectedChecksum: string
        expectedSize: number
      },
      options: { io: typeof io },
    ) => Promise<string>

    await expect(verifiedReadWithIo({
      directory,
      fileName: 'artifact.json',
      filePath,
      expectedChecksum: sha256(body),
      expectedSize: Buffer.byteLength(body),
    }, { io })).rejects.toThrow(/changed|replaced|identity/i)
  })

  it('restores rather than deletes an unverified replacement introduced at deletion time', async () => {
    const root = await temporaryRoot()
    const directory = path.join(root, 'backups')
    const filePath = path.join(directory, 'artifact.json')
    const originalMovedPath = path.join(directory, 'original-moved.json')
    const replacementPath = path.join(directory, 'replacement.json')
    const originalBody = '{"original":true}'
    const replacementBody = '{"attacker":true}'
    await mkdir(directory)
    await writeFile(filePath, originalBody, { mode: 0o600 })
    await writeFile(replacementPath, replacementBody, { mode: 0o600 })
    let swapped = false
    const io = {
      ...realIo,
      async rename(oldPath: string, newPath: string) {
        if (oldPath === filePath && !swapped) {
          swapped = true
          await rename(filePath, originalMovedPath)
          await rename(replacementPath, filePath)
        }
        await rename(oldPath, newPath)
      },
    }
    const deleteWithIo = deleteVerifiedPrivateBackupFile as unknown as (
      input: {
        directory: string
        fileName: string
        filePath: string
        expectedChecksum: string
        expectedSize: number
      },
      options: { io: typeof io },
    ) => Promise<'deleted' | 'missing'>

    await expect(deleteWithIo({
      directory,
      fileName: 'artifact.json',
      filePath,
      expectedChecksum: sha256(originalBody),
      expectedSize: Buffer.byteLength(originalBody),
    }, { io })).rejects.toThrow(/identity changed/i)

    await expect(readFile(filePath, 'utf8')).resolves.toBe(replacementBody)
    await expect(readFile(originalMovedPath, 'utf8')).resolves.toBe(originalBody)
  })

  it('does not claim deletion when the quarantined inode is replaced immediately before unlink', async () => {
    const root = await temporaryRoot()
    const directory = path.join(root, 'backups')
    const filePath = path.join(directory, 'artifact.json')
    const escapedOriginalPath = path.join(directory, 'escaped-original.json')
    const originalBody = '{"original":true}'
    await mkdir(directory)
    await writeFile(filePath, originalBody, { mode: 0o600 })
    let replaced = false
    const io = {
      ...realIo,
      async unlink(candidate: string) {
        if (!replaced && path.basename(candidate).includes('.delete-')) {
          replaced = true
          await rename(candidate, escapedOriginalPath)
          await writeFile(candidate, '{"replacement":true}', { mode: 0o600 })
        }
        await unlink(candidate)
      },
    }
    const deleteWithIo = deleteVerifiedPrivateBackupFile as unknown as (
      input: {
        directory: string
        fileName: string
        filePath: string
        expectedChecksum: string
        expectedSize: number
      },
      options: { io: typeof io },
    ) => Promise<'deleted' | 'missing' | 'deleted_with_durability_warning'>

    await expect(deleteWithIo({
      directory,
      fileName: 'artifact.json',
      filePath,
      expectedChecksum: sha256(originalBody),
      expectedSize: Buffer.byteLength(originalBody),
    }, { io })).rejects.toThrow(/identity|integrity|link|deletion/i)

    await expect(readFile(escapedOriginalPath, 'utf8')).resolves.toBe(originalBody)
    await expect(access(filePath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reports post-delete identity uncertainty without removing a replacement at the original path', async () => {
    const root = await temporaryRoot()
    const directory = path.join(root, 'backups')
    const filePath = path.join(directory, 'artifact.json')
    const originalBody = '{"original":true}'
    const replacementBody = '{"replacement":true}'
    await mkdir(directory)
    await writeFile(filePath, originalBody, { mode: 0o600 })
    let replacementCreated = false
    const io = {
      ...realIo,
      async unlink(candidate: string) {
        await unlink(candidate)
        if (!replacementCreated && path.basename(candidate).includes('.delete-')) {
          replacementCreated = true
          await writeFile(filePath, replacementBody, { mode: 0o600 })
        }
      },
    }
    const deleteWithIo = deleteVerifiedPrivateBackupFile as unknown as (
      input: {
        directory: string
        fileName: string
        filePath: string
        expectedChecksum: string
        expectedSize: number
      },
      options: { io: typeof io },
    ) => Promise<
      | 'deleted'
      | 'missing'
      | 'deleted_with_durability_warning'
      | 'post_delete_identity_uncertain'
    >

    await expect(deleteWithIo({
      directory,
      fileName: 'artifact.json',
      filePath,
      expectedChecksum: sha256(originalBody),
      expectedSize: Buffer.byteLength(originalBody),
    }, { io })).resolves.toBe('post_delete_identity_uncertain')
    await expect(readFile(filePath, 'utf8')).resolves.toBe(replacementBody)
  })

  it('reports a durability warning without restoring a deleted file when directory fsync fails', async () => {
    const root = await temporaryRoot()
    const directory = path.join(root, 'backups')
    const filePath = path.join(directory, 'artifact.json')
    const body = '{"safe":true}'
    await mkdir(directory)
    await writeFile(filePath, body, { mode: 0o600 })
    let deleted = false
    const io = {
      ...realIo,
      async unlink(candidate: string) {
        await unlink(candidate)
        if (path.basename(candidate).includes('.delete-')) deleted = true
      },
      async open(candidate: string, flags: string | number, mode?: number) {
        const handle = await open(candidate, flags, mode)
        if (candidate !== directory) return handle
        return {
          chmod: handle.chmod.bind(handle),
          close: handle.close.bind(handle),
          readFile: handle.readFile.bind(handle),
          stat: handle.stat.bind(handle),
          writeFile: handle.writeFile.bind(handle),
          async sync() {
            if (deleted) throw Object.assign(new Error('simulated post-delete directory fsync failure'), { code: 'EIO' })
            await handle.sync()
          },
        }
      },
    }
    const deleteWithIo = deleteVerifiedPrivateBackupFile as unknown as (
      input: {
        directory: string
        fileName: string
        filePath: string
        expectedChecksum: string
        expectedSize: number
      },
      options: { io: typeof io },
    ) => Promise<'deleted' | 'missing' | 'deleted_with_durability_warning'>

    await expect(deleteWithIo({
      directory,
      fileName: 'artifact.json',
      filePath,
      expectedChecksum: sha256(body),
      expectedSize: Buffer.byteLength(body),
    }, { io })).resolves.toBe('deleted_with_durability_warning')
    await expect(access(filePath)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
