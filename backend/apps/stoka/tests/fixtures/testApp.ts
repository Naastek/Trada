import { createApp } from '../../server/createApp'
import { createTestPool } from './testDb'
import { afterEach } from 'vitest'
import http from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const openServers = new Set<http.Server>()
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

function listen(server: http.Server) {
  return new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
}

afterEach(async () => {
  const servers = [...openServers]
  openServers.clear()
  try {
    await Promise.all(servers.map((server) => new Promise<void>((resolve, reject) => {
      if (!server.listening) {
        resolve()
        return
      }
      server.close((error) => {
        if (error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') {
          reject(error)
          return
        }
        resolve()
      })
    })))
  } finally {
    await cleanupTestBackupDirectories()
  }
})

export async function createListeningTestServer(app: ReturnType<typeof createApp>) {
  const server = http.createServer(app)
  openServers.add(server)
  await listen(server)
  return server
}

export async function createSeededTestApp() {
  const pool = await createTestPool(true)
  const backupDirectory = await mkdtemp(path.join(os.tmpdir(), 'trada-stoka-test-backups-'))
  backupDirectories.add(backupDirectory)
  const app = await createListeningTestServer(createApp({ pool, useMemorySession: true, backupDirectory }))
  return { app, backupDirectory, pool }
}
