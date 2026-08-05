import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  buildAttachmentInventory,
  finalizeBackup,
  verifyBackup,
  writeAttachmentInventory,
} from './backup-manifest.mjs'

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'richer-backup-manifest-'))
  const storage = path.join(root, 'storage')
  const backup = path.join(root, 'backup-20260805')
  await mkdir(path.join(storage, 'contracts'), { recursive: true })
  await mkdir(backup)
  await writeFile(path.join(storage, 'contracts', 'a.pdf'), 'contract-a')
  await writeFile(path.join(storage, 'note.txt'), 'note')
  await writeFile(path.join(backup, 'database.dump'), 'custom-dump-fixture')
  await writeFile(path.join(backup, 'attachments.tar'), 'tar-fixture')
  writeAttachmentInventory(storage, path.join(backup, 'attachments-manifest.json'))
  return { root, storage, backup }
}

test('attachment inventory is deterministic and sorted', async () => {
  const { root, storage } = await fixture()
  try {
    assert.deepEqual(buildAttachmentInventory(storage).entries.map((entry) => entry.path), [
      'contracts/a.pdf',
      'note.txt',
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('attachment inventory rejects symbolic links', async () => {
  const { root, storage } = await fixture()
  try {
    await symlink(path.join(storage, 'note.txt'), path.join(storage, 'linked-note'))
    assert.throws(() => buildAttachmentInventory(storage), /rejects symbolic links/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('backup manifest binds database, archive and attachment inventory checksums', async () => {
  const { root, backup } = await fixture()
  try {
    const manifest = finalizeBackup(backup, 'backup-20260805')
    assert.equal(manifest.application, 'richer')
    assert.equal(manifest.databaseSnapshot, 'pg-dump-consistent-snapshot')
    assert.equal(verifyBackup(backup).attachments.entryCount, 2)

    await writeFile(path.join(backup, 'database.dump'), 'tampered-dump')
    assert.throws(() => verifyBackup(backup), /checksum mismatch/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('backup manifest rejects a changed attachment manifest', async () => {
  const { root, backup } = await fixture()
  try {
    finalizeBackup(backup, 'backup-20260805')
    const inventoryPath = path.join(backup, 'attachments-manifest.json')
    const inventory = JSON.parse(await readFile(inventoryPath, 'utf8'))
    inventory.entries[0].sizeBytes += 1
    await writeFile(inventoryPath, `${JSON.stringify(inventory)}\n`)
    assert.throws(() => verifyBackup(backup), /checksum mismatch/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
