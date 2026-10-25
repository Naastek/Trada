#!/usr/bin/env node
import { chmodSync, closeSync, constants, fsyncSync, linkSync, lstatSync, mkdtempSync, openSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { inspectFeishuIdentityStorage, verifyFeishuIdentityDatabase } from './feishu-identity-storage.mjs'
import { acquireFeishuIdentityLifecycleLock } from './feishu-identity-lifecycle.mjs'

function syncFile(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try { fsyncSync(fd) } finally { closeSync(fd) }
}
function exists(path) {
  try { lstatSync(path); return true } catch (error) { if (error.code === 'ENOENT') return false; throw error }
}

/** Explicit first initialization only; never a recovery or an enable operation. */
export async function bootstrapFeishuIdentity({ passauthSqlitePath, confirm = false } = {}) {
  if (confirm !== true) throw new Error('Explicit --confirm-create-empty-identity-store is required')
  const lock = acquireFeishuIdentityLifecycleLock(passauthSqlitePath)
  try { return await bootstrapLocked(passauthSqlitePath) } finally { lock.release() }
}

async function bootstrapLocked(passauthSqlitePath) {
  const storage = inspectFeishuIdentityStorage({ enabled: false, passauthSqlitePath })
  if (storage.state !== 'disabled-uninitialized') throw new Error('Identity storage already exists; bootstrap never overwrites it')
  const parent = dirname(storage.path)
  const parentInfo = lstatSync(parent)
  if (parentInfo.uid !== process.getuid?.()) throw new Error('Bootstrap must run as the identity service owner')
  const authInfo = lstatSync(passauthSqlitePath)
  if (!authInfo.isFile() || authInfo.isSymbolicLink() || authInfo.nlink !== 1) throw new Error('PassAuth database must be an existing regular single-link file')
  const auth = new DatabaseSync(passauthSqlitePath, { readOnly: true })
  try {
    if (!auth.prepare("select name from sqlite_schema where type='table' and name='shared_accounts'").get()) throw new Error('PassAuth database identity mismatch')
  } finally { auth.close() }
  const marker = join(parent, '.feishu-identity-initialized.json')
  if (exists(marker)) throw new Error('Initialization marker exists; recover the existing identity store instead of recreating it')

  // Publish the one-way intent before creating anything. A failed attempt is
  // deliberately blocked until an operator investigates; it cannot erase loss.
  const markerFd = openSync(marker, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  try {
    writeFileSync(markerFd, `${JSON.stringify({ schemaVersion: 1, operation: 'first-initialization', createdAt: new Date().toISOString() })}\n`)
    fsyncSync(markerFd)
  } finally { closeSync(markerFd) }
  syncFile(parent)
  const stage = mkdtempSync(join(parent, '.feishu-identity-bootstrap-'))
  chmodSync(stage, 0o700)
  const stagedPath = join(stage, 'feishu-identity.sqlite')
  try {
    const { createFeishuIdentityStore } = await import('@trada/feishu-identity/store')
    const oldUmask = process.umask(0o077)
    try { const store = createFeishuIdentityStore(stagedPath); store.close() } finally { process.umask(oldUmask) }
    chmodSync(stagedPath, 0o600)
    verifyFeishuIdentityDatabase(stagedPath)
    syncFile(stagedPath)
    // link is an atomic no-replace claim, unlike rename over an existing entry.
    linkSync(stagedPath, storage.path)
    unlinkSync(stagedPath)
    syncFile(parent)
    const verified = inspectFeishuIdentityStorage({ enabled: false, passauthSqlitePath })
    return { state: verified.state, created: true, initializationMarker: marker }
  } finally {
    // Only this invocation's private stage is removed. Intent and final store
    // remain after any error, including a competing destination entry.
    rmSync(stage, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const pathIndex = args.indexOf('--passauth-sqlite')
  if (pathIndex < 0 || !args[pathIndex + 1] || args.length !== 3 || !args.includes('--confirm-create-empty-identity-store')) {
    throw new Error('Usage: bootstrap-feishu-identity.mjs --passauth-sqlite <absolute-path> --confirm-create-empty-identity-store')
  }
  console.log(JSON.stringify(await bootstrapFeishuIdentity({ passauthSqlitePath: args[pathIndex + 1], confirm: true })))
}
