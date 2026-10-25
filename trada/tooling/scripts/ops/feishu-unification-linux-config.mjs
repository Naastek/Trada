import { randomUUID } from 'node:crypto'
import { chmodSync, chownSync, closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { LINUX_PATHS, sha256File, snapshotConfig, writePrivateJsonExclusive } from './feishu-unification-linux-fs.mjs'

function syncDirectory(directory) {
  const fd = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

function atomicOwnedFile(filename, bytes, owner) {
  const directory = path.dirname(filename)
  const parent = lstatSync(directory)
  if (!parent.isDirectory() || parent.isSymbolicLink() || parent.mode & 0o022) throw new Error('unsafe private file parent')
  const existing = (() => { try { return lstatSync(filename) } catch (error) { if (error.code === 'ENOENT') return null; throw error } })()
  if (existing && (!existing.isFile() || existing.isSymbolicLink() || existing.nlink !== 1)) throw new Error('unsafe existing private file')
  const temp = path.join(directory, `.${path.basename(filename)}.${randomUUID()}.tmp`)
  const fd = openSync(temp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)
  try {
    writeFileSync(fd, bytes)
    chownSync(temp, owner.uid, owner.gid)
    chmodSync(temp, owner.mode)
    fsyncSync(fd)
  } finally { closeSync(fd) }
  renameSync(temp, filename)
  syncDirectory(directory)
  return sha256File(filename)
}

function updatedEnvironment(original, updates) {
  const result = []
  const seen = new Set()
  for (const line of original.split(/\r?\n/)) {
    const found = /^(?:export )?([A-Z][A-Z0-9_]*)=/.exec(line)
    if (found && Object.hasOwn(updates, found[1])) {
      if (seen.has(found[1])) throw new Error(`duplicate environment key ${found[1]}`)
      seen.add(found[1])
      continue
    }
    result.push(line)
  }
  while (result.length && result.at(-1) === '') result.pop()
  for (const [key, value] of Object.entries(updates)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key) || !/^[A-Za-z0-9_./-]+$/.test(value)) throw new Error('unsafe environment update')
    result.push(`${key}=${value}`)
  }
  return `${result.join('\n')}\n`
}

export function installPrivateConfiguration({ paths = LINUX_PATHS, operation, credentials, tenant, orgAlias, serviceUid, serviceGid }) {
  if (!/^[a-z][a-z0-9-]{1,63}$/.test(orgAlias) ||
      credentials.appId !== tenant.appId || tenant.tenantKey !== tenant.nativeProof?.tenantKey) {
    throw new Error('ingress identity differs from native tenant proof')
  }
  const receiptDir = path.join(operation.directory, 'config-rollback')
  mkdirSync(receiptDir, { mode: 0o700 })
  const previous = {}
  for (const app of ['passauth', 'seal', 'expenses']) {
    previous[app] = snapshotConfig(paths.env[app], path.join(receiptDir, `${app}.env`))
  }
  // The ingress config has no old file in the disabled state. An existing file
  // means a previous attempt needs operator reconciliation before retry.
  try { lstatSync(paths.ingress); throw new Error('ingress config already exists') }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  const ingress = {
    schemaVersion: 1,
    organizations: [{ orgAlias, appId: credentials.appId, tenantKey: tenant.tenantKey,
      verificationToken: credentials.verificationToken, encryptKey: credentials.encryptKey }],
  }
  const ingressSha = atomicOwnedFile(paths.ingress, `${JSON.stringify(ingress)}\n`,
    { uid: serviceUid, gid: serviceGid, mode: 0o600 })
  const installed = {}
  for (const app of ['passauth', 'seal', 'expenses']) {
    const st = lstatSync(paths.env[app])
    const updates = { TRADA_FEISHU_IDENTITY_ENABLED: '1' }
    if (app === 'passauth') {
      updates.FEISHU_IDENTITY_SQLITE_PATH = paths.db.identity
      updates.TRADA_FEISHU_INGRESS_CONFIG_PATH = paths.ingress
    }
    const bytes = updatedEnvironment(readFileSync(paths.env[app], 'utf8'), updates)
    installed[app] = atomicOwnedFile(paths.env[app], bytes,
      { uid: st.uid, gid: st.gid, mode: st.mode & 0o777 })
  }
  writePrivateJsonExclusive(path.join(operation.directory, 'config-receipt.json'), {
    schemaVersion: 1, operationId: operation.id, previous, installed, ingressSha,
    createdAt: new Date().toISOString(),
  })
  return { threeFlagsEnabled: true, envRollbackReceipt: true, ingressPrivate: true, atomic: true }
}
