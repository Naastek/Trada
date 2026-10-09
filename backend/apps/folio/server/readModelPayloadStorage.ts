import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { HttpError } from './httpError.js'

const BATCH_CHARGE = 2048
const PAYLOAD_CHARGE = 512
const BLOCKED = '只读采集存储预算已用尽，采集已暂停；请核对容量并显式提高预算'
export interface ReadModelStorageStatus { blocked: boolean; reason: string | null; chargedBytes: number; batchCount: number; byteLimit: number; batchLimit: number }
type Row = Record<string, unknown>
type Transactional = <T>(work: () => T) => T
class CapacityError extends Error {}
export function readModelStorageLimits(env: NodeJS.ProcessEnv = process.env) {
  function limit(name: string, fallback: number, min: number, max: number) {
    if (env[name] === undefined) return fallback
    const value = Number(env[name])
    if (!/^\d+$/.test(env[name]!) || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${name} is outside the supported storage budget`)
    return value
  }
  return { byteLimit: limit('FOLIO_READ_MODEL_MAX_BYTES', 512 * 1024 * 1024, 16 * 1024, 2 * 1024 * 1024 * 1024), batchLimit: limit('FOLIO_READ_MODEL_MAX_BATCHES', 1_000_000, 1, 1_000_000) }
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(item => canonical(item)).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([name, item]) => `${JSON.stringify(name)}:${canonical(item)}`).join(',')}}`
  return JSON.stringify(value) ?? 'null'
}
/** Logical UTF-8 storage budget with conservative per-row allowance, not a filesystem quota.
 * Counters include legacy inline payloads once; all future allocations are transactional.
 * No payload or historical batch is deleted or rewritten by this module. */
export function createReadModelPayloadStorage(db: DatabaseSync, transactional: Transactional) {
  const limits = readModelStorageLimits()
  db.exec(`create table if not exists folio_read_model_payloads (hash text primary key, payload_json text not null);
    create table if not exists folio_read_model_storage (singleton integer primary key check(singleton=1), charged_bytes integer not null, batch_count integer not null, byte_limit integer not null, batch_limit integer not null, blocked_reason text);`)
  transactional(() => {
    const old = db.prepare('select * from folio_read_model_storage where singleton=1').get() as Row | undefined
    if (!old) {
      // One-time adoption of existing inline rows, not a per-poll full-table scan.
      const batches = db.prepare('select count(*) as count,coalesce(sum(length(cast(snapshot_json as blob))+length(cast(baseline_json as blob))),0) as bytes from folio_read_model_batches').get() as Row
      const payloads = db.prepare('select count(*) as count,coalesce(sum(length(cast(payload_json as blob))),0) as bytes from folio_read_model_payloads').get() as Row
      const bytes = Number(batches.bytes) + Number(batches.count) * BATCH_CHARGE + Number(payloads.bytes) + Number(payloads.count) * PAYLOAD_CHARGE
      db.prepare('insert into folio_read_model_storage values(1,?,?,?,?,?)').run(bytes, Number(batches.count), limits.byteLimit, limits.batchLimit, bytes >= limits.byteLimit || Number(batches.count) >= limits.batchLimit ? BLOCKED : null)
    } else {
      if (![old.charged_bytes, old.batch_count, old.byte_limit, old.batch_limit].every(value => Number.isSafeInteger(Number(value)) && Number(value) >= 0)) throw new Error('Invalid read-model storage accounting')
      // An omitted override must never silently widen a previously configured
      // limit or clear a durable block after restart.
      if (process.env.FOLIO_READ_MODEL_MAX_BYTES === undefined) limits.byteLimit = Number(old.byte_limit)
      if (process.env.FOLIO_READ_MODEL_MAX_BATCHES === undefined) limits.batchLimit = Number(old.batch_limit)
      if (limits.byteLimit < 16384 || limits.byteLimit > 2147483648 || limits.batchLimit < 1 || limits.batchLimit > 1000000) throw new Error('Invalid persisted read-model storage limits')
      const over = Number(old.charged_bytes) >= limits.byteLimit || Number(old.batch_count) >= limits.batchLimit
      const raised = limits.byteLimit > Number(old.byte_limit) || limits.batchLimit > Number(old.batch_limit)
      const reason = over ? BLOCKED : raised ? null : old.blocked_reason
      db.prepare('update folio_read_model_storage set byte_limit=?,batch_limit=?,blocked_reason=? where singleton=1').run(limits.byteLimit, limits.batchLimit, reason === null ? null : String(reason))
    }
  })
  function status(): ReadModelStorageStatus {
    const row = db.prepare('select * from folio_read_model_storage where singleton=1').get() as Row
    return { blocked: row.blocked_reason !== null, reason: row.blocked_reason === null ? null : String(row.blocked_reason), chargedBytes: Number(row.charged_bytes), batchCount: Number(row.batch_count), byteLimit: Number(row.byte_limit), batchLimit: Number(row.batch_limit) }
  }
  function assertWritable() { if (status().blocked) throw new HttpError(507, BLOCKED) }
  function reserve(bytes: number, batches = 0) {
    assertWritable()
    const current = status()
    if (bytes > current.byteLimit - current.chargedBytes || batches > current.batchLimit - current.batchCount) throw new CapacityError(BLOCKED)
    db.prepare('update folio_read_model_storage set charged_bytes=charged_bytes+?,batch_count=batch_count+? where singleton=1').run(bytes, batches)
  }
  return {
    status, assertWritable,
    reserveBatch() { reserve(BATCH_CHARGE, 1) },
    write<T>(work: () => T): T {
      try { return work() } catch (error) {
        if (!(error instanceof CapacityError)) throw error
        // The caller's transaction is already rolled back. This fixed row
        // survives a failed stage even when the last batch was published.
        transactional(() => { db.prepare('update folio_read_model_storage set blocked_reason=? where singleton=1').run(BLOCKED) })
        throw new HttpError(507, BLOCKED)
      }
    },
    encode(value: unknown) {
      const json = canonical(value)
      const hash = createHash('sha256').update(json).digest('hex')
      const existing = db.prepare('select payload_json from folio_read_model_payloads where hash=?').get(hash) as Row | undefined
      if (existing && existing.payload_json !== json) throw new Error('Read-model payload identity mismatch')
      if (!existing) {
        reserve(Buffer.byteLength(json, 'utf8') + PAYLOAD_CHARGE)
        db.prepare('insert into folio_read_model_payloads(hash,payload_json) values(?,?)').run(hash, json)
      }
      return JSON.stringify({ readModelPayload: 1, hash })
    },
    decode(json: string): unknown {
      const value: unknown = JSON.parse(json)
      if (!value || typeof value !== 'object' || !('readModelPayload' in value)) return value
      if (value.readModelPayload !== 1 || !('hash' in value) || typeof value.hash !== 'string' || !/^[a-f0-9]{64}$/.test(value.hash)) throw new Error('Invalid read-model payload reference')
      const row = db.prepare('select payload_json from folio_read_model_payloads where hash=?').get(value.hash) as Row | undefined
      if (!row || createHash('sha256').update(String(row.payload_json)).digest('hex') !== value.hash) throw new Error('Read-model payload missing or corrupt')
      return JSON.parse(String(row.payload_json)) as unknown
    },
  }
}
