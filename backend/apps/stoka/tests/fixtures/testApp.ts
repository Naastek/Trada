import { createApp } from '../../server/createApp'
import { createTestPool } from './testDb'
import { afterEach } from 'vitest'
import { cleanupTestServers, createListeningTestServer } from './testHttp'
export { createListeningTestServer } from './testHttp'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const backupDirectories = new Set<string>()

export async function cleanupTestBackupDirectories() {
  const directories = [...backupDirectories]
  const failures: unknown[] = []
  for (const directory of directories) {
    try {
      await rm(directory, { force: true, recursive: true })
      backupDirectories.delete(directory)
    } catch (error) {
      failures.push(new Error(`Failed to remove Stoka test backup directory: ${directory}`, { cause: error }))
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Failed to clean Stoka test backup directories')
}

afterEach(async () => {
  try {
    await cleanupTestServers()
  } finally {
    await cleanupTestBackupDirectories()
  }
})

export async function createSeededTestApp() {
  const pool = await createTestPool(true)
  const backupDirectory = await mkdtemp(path.join(os.tmpdir(), 'trada-stoka-test-backups-'))
  backupDirectories.add(backupDirectory)
  const app = await createListeningTestServer(createApp({ pool, useMemorySession: true, backupDirectory }))
  return { app, backupDirectory, pool }
}
