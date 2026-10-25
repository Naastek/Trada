import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs'
import path from 'node:path'

export interface IngressOrganization {
  orgAlias: string
  appId: string
  tenantKey: string
  verificationToken: string
  encryptKey: string
}

export interface IngressRuntimeConfig {
  organizations: IngressOrganization[]
  internalToken: string
}

const FILE_MAX_BYTES = 64 * 1024
const PLACEHOLDER = /(?:example|placeholder|change[-_ ]?me|synthetic|default|replace[-_ ]?me|your[-_ ]?key)/i

function fail(message: string): never {
  throw new Error(`Feishu ingress configuration: ${message}`)
}

function sameInode(a: { dev: number; ino: number }, b: { dev: number; ino: number }) {
  return a.dev === b.dev && a.ino === b.ino
}

function safeParent(directory: string): { dev: number; ino: number; mode: number } {
  let current = path.parse(directory).root
  for (const component of directory.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, component)
    const info = lstatSync(current)
    if (!info.isDirectory() || info.isSymbolicLink()) fail('path must contain only real directories')
  }
  const parent = lstatSync(directory)
  const uid = process.getuid?.()
  if ((uid !== undefined && parent.uid !== uid && parent.uid !== 0) || (parent.mode & 0o022) !== 0) {
    fail('parent owner or permissions are unsafe')
  }
  return parent
}

function strongInternalToken(value: unknown): string {
  if (typeof value !== 'string' || value !== value.trim() || Buffer.byteLength(value, 'utf8') < 32 ||
      value.length > 512 || PLACEHOLDER.test(value)) fail('TRADA_INTERNAL_TOKEN is weak or a placeholder')
  return value
}

function providerSecret(value: unknown, label: string): string {
  // Provider values can be shorter than Trada's internal token. The AES
  // implementation hashes Encrypt Key to 32 bytes, so input length is not
  // the AES key-size constraint. Keep input bounds and placeholder checks.
  if (typeof value !== 'string' || value !== value.trim() || Buffer.byteLength(value, 'utf8') < 1 ||
      Buffer.byteLength(value, 'utf8') > 512 || PLACEHOLDER.test(value)) fail(`${label} is empty, oversized or a placeholder`)
  return value
}

function rejectObviousProviderWeakness(value: string, label: string): string {
  // Feishu-generated keys may be shorter than Trada's internal token. Still
  // reject extremely short values. Provider-generated entropy is checked at
  // deployment from the actual console value, not guessed from its pattern.
  if ([...value].length < 16) fail(`${label} is too weak`)
  return value
}

function exactKeys(value: Record<string, unknown>, expected: string[], label: string) {
  if (Object.keys(value).sort().join(',') !== expected.slice().sort().join(',')) fail(`${label} has unexpected or missing fields`)
}

function nonempty(value: unknown, pattern: RegExp, label: string): string {
  if (typeof value !== 'string' || !pattern.test(value)) fail(`${label} is invalid`)
  return value
}

function parseConfig(input: unknown): IngressOrganization[] {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('JSON root is invalid')
  const root = input as Record<string, unknown>
  exactKeys(root, ['schemaVersion', 'organizations'], 'JSON root')
  if (root.schemaVersion !== 1 || !Array.isArray(root.organizations) || root.organizations.length < 1 || root.organizations.length > 8) {
    fail('schema version or organization count is invalid')
  }
  const orgs = new Set<string>()
  const apps = new Set<string>()
  const tenants = new Set<string>()
  const tokens = new Set<string>()
  const keys = new Set<string>()
  return root.organizations.map((item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('organization entry is invalid')
    const value = item as Record<string, unknown>
    exactKeys(value, ['orgAlias', 'appId', 'tenantKey', 'verificationToken', 'encryptKey'], 'organization entry')
    const orgAlias = nonempty(value.orgAlias, /^[a-z][a-z0-9-]{1,63}$/, 'orgAlias')
    const appId = nonempty(value.appId, /^cli_[A-Za-z0-9]{8,128}$/, 'appId')
    const tenantKey = nonempty(value.tenantKey, /^[A-Za-z0-9_-]{3,128}$/, 'tenantKey')
    const verificationToken = rejectObviousProviderWeakness(providerSecret(value.verificationToken, 'Verification Token'), 'Verification Token')
    const encryptKey = rejectObviousProviderWeakness(providerSecret(value.encryptKey, 'Encrypt Key'), 'Encrypt Key')
    if (orgs.has(orgAlias) || apps.has(appId) || tenants.has(tenantKey) || tokens.has(verificationToken) || keys.has(encryptKey)) {
      fail('organization, app, tenant or event credentials are duplicated')
    }
    orgs.add(orgAlias); apps.add(appId); tenants.add(tenantKey); tokens.add(verificationToken); keys.add(encryptKey)
    return {
      orgAlias, appId, tenantKey, verificationToken, encryptKey,
    }
  })
}

/** No path means no router is mounted. A configured path must be a private immutable regular file. */
export function loadIngressConfig(env: NodeJS.ProcessEnv = process.env): IngressRuntimeConfig | null {
  const filename = env.TRADA_FEISHU_INGRESS_CONFIG_PATH
  if (filename === undefined) return null
  if (!path.isAbsolute(filename) || path.normalize(filename) !== filename) fail('path must be normalized and absolute')
  const parentPath = path.dirname(filename)
  const parent = safeParent(parentPath)
  const before = lstatSync(filename)
  const uid = process.getuid?.()
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 ||
      (uid !== undefined && before.uid !== uid) || (before.mode & 0o7777) !== 0o600 ||
      before.size < 2 || before.size > FILE_MAX_BYTES) fail('file owner, type, size or permissions are unsafe')
  const fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW)
  let contents: string
  try {
    const opened = fstatSync(fd)
    if (!sameInode(opened, before) || opened.size !== before.size) fail('file changed while opening')
    contents = readFileSync(fd, 'utf8')
    const after = fstatSync(fd)
    const visible = lstatSync(filename)
    const finalParent = lstatSync(parentPath)
    if (!sameInode(after, before) || after.size !== before.size || after.mtimeMs !== before.mtimeMs ||
        !sameInode(visible, before) || visible.size !== before.size || visible.mtimeMs !== before.mtimeMs ||
        !sameInode(finalParent, parent) || finalParent.mode !== parent.mode ||
        Buffer.byteLength(contents, 'utf8') > FILE_MAX_BYTES) fail('file changed while reading')
  } finally { closeSync(fd) }
  let parsed: unknown
  try { parsed = JSON.parse(contents) } catch { fail('JSON is invalid') }
  return {
    organizations: parseConfig(parsed),
    internalToken: strongInternalToken(env.TRADA_INTERNAL_TOKEN),
  }
}
