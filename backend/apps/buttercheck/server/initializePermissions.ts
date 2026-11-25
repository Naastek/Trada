import { closeSync, openSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openTradaSqlite } from '@trada/backend-kit/sqlite'
import { createCapabilityPermissions } from './capabilityPermissions.js'

/** Explicit first-install step. Runtime never silently recreates a lost permission database. */
export function initializePermissionDatabase(filename: string) {
  if (!isAbsolute(filename)) throw new Error('Permission database path must be absolute')
  const descriptor = openSync(filename, 'wx', 0o600)
  closeSync(descriptor)
  const db = openTradaSqlite(filename)
  try { createCapabilityPermissions(db); if (db.prepare('pragma quick_check').get()?.quick_check !== 'ok') throw new Error('Permission database initialization failed') } finally { db.close() }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 3) throw new Error('An explicit permission database path is required')
  initializePermissionDatabase(process.argv[2])
}
