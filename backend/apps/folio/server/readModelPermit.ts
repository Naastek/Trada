import { constants, openSync, closeSync, fstatSync, lstatSync, readFileSync, realpathSync, existsSync } from 'node:fs'
import { dirname, basename, join, isAbsolute } from 'node:path'

export interface ReadModelStartupInput { journalPath: string; releasePath: string; commit: string; sqlitePath: string; sourceIdentity: string; runtimeMode?: 'read-model' | 'primary' }
declare const permitBrand: unique symbol
export type ReadModelStartupPermit = Readonly<ReadModelStartupInput> & { readonly [permitBrand]: true }
const issued = new WeakSet<object>()
function canonical(value: string) {
  if (!isAbsolute(value)) throw new Error('Read-model paths must be absolute')
  return existsSync(value) ? realpathSync(value) : join(realpathSync(dirname(value)), basename(value))
}
function verify(input: ReadModelStartupInput) {
  const fd = openSync(input.journalPath, constants.O_RDONLY | constants.O_NOFOLLOW)
  let j
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o022)) throw new Error('Invalid read-model journal')
    j = JSON.parse(readFileSync(fd, 'utf8'))
    const after = lstatSync(input.journalPath)
    if (after.dev !== stat.dev || after.ino !== stat.ino || after.isSymbolicLink()) throw new Error('Read-model journal changed')
  } finally { closeSync(fd) }
  if ((j.runtimeMode ?? 'read-model') !== (input.runtimeMode ?? 'read-model')) throw new Error('Folio runtime mode mismatch')
  const release = canonical(input.releasePath)
  const metadata = JSON.parse(readFileSync(join(release, '.trada-release.json'), 'utf8'))
  if (metadata.source?.dirty !== false || metadata.source?.commit !== input.commit || !/^[a-f0-9]{40}$/.test(input.commit)) throw new Error('Read-model release identity mismatch')
  if (j.schemaVersion !== 1 || !['initializing', 'validating', 'active'].includes(j.phase) || !/^[a-f0-9]{64}$/.test(j.backupDigest) || !/^[a-f0-9]{64}$/.test(input.sourceIdentity) || !Array.isArray(j.history) || !j.history.length) throw new Error('Read-model startup not permitted')
  const transitions: Record<string, string[]> = { prepared: ['initializing', 'recovery-required'], initializing: ['validating', 'recovery-required'], validating: ['active', 'recovery-required'], active: ['recovery-required', 'prepared'], 'recovery-required': ['validating', 'prepared'] }
  if (j.history[0]?.phase !== 'prepared' || j.history.at(-1)?.phase !== j.phase) throw new Error('Invalid read-model history')
  for (let i = 1; i < j.history.length; i++) if (!transitions[j.history[i - 1].phase]?.includes(j.history[i].phase)) throw new Error('Invalid read-model history')
  if (j.releasePath !== release || j.commit !== input.commit || j.sourceIdentity !== input.sourceIdentity || j.sqlitePath !== canonical(input.sqlitePath)) throw new Error('Read-model journal binding mismatch')
}
export function verifyReadModelStartup(input: ReadModelStartupInput): ReadModelStartupPermit {
  verify(input)
  const permit = Object.freeze({ ...input }) as ReadModelStartupPermit
  issued.add(permit); return permit
}
export function assertReadModelPermit(permit: ReadModelStartupPermit, context: { sqlitePath: string; sourceIdentity?: string }): void {
  if (!permit || permit.runtimeMode === 'primary' || !issued.has(permit)) throw new Error('Read-model startup permit required')
  verify(permit)
  if (canonical(context.sqlitePath) !== canonical(permit.sqlitePath) || context.sourceIdentity !== undefined && context.sourceIdentity !== permit.sourceIdentity) throw new Error('Read-model permit context mismatch')
}

export function verifyPrimaryStartup(input: ReadModelStartupInput, initializing = false): ReadModelStartupPermit {
  const permit = verifyReadModelStartup({ ...input, runtimeMode: 'primary' })
  if (!initializing && JSON.parse(readFileSync(input.journalPath, 'utf8')).phase === 'initializing') throw new Error('Primary database initialization is not complete')
  return permit
}
export function assertPrimaryPermit(permit: ReadModelStartupPermit, context: { sqlitePath: string }): void {
  if (!permit || permit.runtimeMode !== 'primary' || !issued.has(permit)) throw new Error('Primary startup permit required')
  verify(permit)
  if (canonical(context.sqlitePath) !== canonical(permit.sqlitePath)) throw new Error('Primary permit context mismatch')
}
