import type { QueryResultRow } from 'pg'
import type { Queryable } from './sequences.js'

const CORE_SCHEMA_CACHE_TTL_MS = 60_000

type CachedEntry<T> = {
  value: T
  expiresAt: number
  epoch: number
}

type ClientSchemaCache = {
  tables: Map<string, CachedEntry<boolean>>
  tableInFlight: Map<string, Promise<boolean>>
  columns: Map<string, CachedEntry<ReadonlySet<string>>>
  columnInFlight: Map<string, Promise<ReadonlySet<string>>>
}

const clientSchemaCaches = new WeakMap<object, ClientSchemaCache>()
let coreSchemaCacheEpoch = 0

function getClientSchemaCache(client: Queryable): ClientSchemaCache | null {
  if (!client || typeof client !== 'object') return null
  let cache = clientSchemaCaches.get(client)
  if (!cache) {
    cache = {
      tables: new Map(),
      tableInFlight: new Map(),
      columns: new Map(),
      columnInFlight: new Map(),
    }
    clientSchemaCaches.set(client, cache)
  }
  return cache
}

/**
 * Clears cached positive table/column metadata.
 * Called automatically at the end of core schema DDL / migration helpers so runtime
 * `CREATE TABLE` / `ALTER TABLE` operations are visible immediately with zero stale cache.
 */
export function clearCoreSchemaCache(client?: Queryable): void {
  if (client && typeof client === 'object') {
    clientSchemaCaches.delete(client)
  }
  coreSchemaCacheEpoch += 1
}

/**
 * Transaction-safe table existence check compatible with PostgreSQL 16+ and pg-mem.
 * Never swallows real query errors on existing tables.
 * Caches ONLY positive (`true`) results in a WeakMap keyed by `client` (TTL 60s) with in-flight coalescing;
 * `false` is never cached so dynamic `CREATE TABLE` in migrations/tests is seen immediately.
 */
export async function safeCoreTableExists(
  client: Queryable,
  schema: string,
  tableName: string,
): Promise<boolean> {
  const cache = getClientSchemaCache(client)
  const key = `${schema}.${tableName}`
  const now = Date.now()
  if (cache) {
    const cached = cache.tables.get(key)
    if (cached && cached.value === true && cached.epoch === coreSchemaCacheEpoch && cached.expiresAt > now) {
      return true
    }
    const existingInFlight = cache.tableInFlight.get(key)
    if (existingInFlight) {
      return existingInFlight
    }
  }

  const startEpoch = coreSchemaCacheEpoch
  const pending = (async (): Promise<boolean> => {
    const res = await client.query<QueryResultRow & { cnt: string | number }>(
      `SELECT count(*) AS cnt
       FROM information_schema.tables
       WHERE table_schema = $1 AND table_name = $2`,
      [schema, tableName],
    )
    if (Number(res.rows[0]?.cnt ?? 0) > 0) {
      if (cache && coreSchemaCacheEpoch === startEpoch) {
        cache.tables.set(key, {
          value: true,
          expiresAt: Date.now() + CORE_SCHEMA_CACHE_TTL_MS,
          epoch: startEpoch,
        })
      }
      return true
    }
    if (schema !== 'public') {
      // pg-mem registers non-public tables under public in information_schema.tables
      const fallback = await client.query<QueryResultRow & { cnt: string | number }>(
        `SELECT count(*) AS cnt
         FROM information_schema.tables
         WHERE table_name = $1`,
        [tableName],
      )
      const exists = Number(fallback.rows[0]?.cnt ?? 0) > 0
      if (exists && cache && coreSchemaCacheEpoch === startEpoch) {
        cache.tables.set(key, {
          value: true,
          expiresAt: Date.now() + CORE_SCHEMA_CACHE_TTL_MS,
          epoch: startEpoch,
        })
      }
      return exists
    }
    return false
  })()

  if (cache) {
    cache.tableInFlight.set(key, pending)
    try {
      return await pending
    } finally {
      if (cache.tableInFlight.get(key) === pending) {
        cache.tableInFlight.delete(key)
      }
    }
  }
  return pending
}

/**
 * Transaction-safe column introspection compatible with PostgreSQL 16+ and pg-mem.
 * Caches ONLY non-empty column sets (`cols.size > 0`) in a WeakMap keyed by `client` (TTL 60s)
 * with in-flight coalescing, always returning a fresh `Set<string>` copy to prevent caller mutation.
 */
export async function safeCoreTableColumns(
  client: Queryable,
  schema: string,
  tableName: string,
): Promise<Set<string>> {
  const cache = getClientSchemaCache(client)
  const key = `${schema}.${tableName}`
  const now = Date.now()
  if (cache) {
    const cached = cache.columns.get(key)
    if (cached && cached.value.size > 0 && cached.epoch === coreSchemaCacheEpoch && cached.expiresAt > now) {
      return new Set(cached.value)
    }
    const existingInFlight = cache.columnInFlight.get(key)
    if (existingInFlight) {
      return new Set(await existingInFlight)
    }
  }

  const startEpoch = coreSchemaCacheEpoch
  const pending = (async (): Promise<ReadonlySet<string>> => {
    const rows = (
      await client.query<QueryResultRow & { column_name: string }>(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = $2`,
        [schema, tableName],
      )
    ).rows
    let cols: Set<string>
    if (rows.length > 0) {
      cols = new Set(rows.map((r) => String(r.column_name)))
    } else if (schema !== 'public') {
      const fallback = (
        await client.query<QueryResultRow & { column_name: string }>(
          `SELECT column_name
           FROM information_schema.columns
           WHERE table_name = $1`,
          [tableName],
        )
      ).rows
      cols = new Set(fallback.map((r) => String(r.column_name)))
    } else {
      cols = new Set()
    }

    if (cols.size > 0 && cache && coreSchemaCacheEpoch === startEpoch) {
      cache.columns.set(key, {
        value: cols,
        expiresAt: Date.now() + CORE_SCHEMA_CACHE_TTL_MS,
        epoch: startEpoch,
      })
    }
    return cols
  })()

  if (cache) {
    cache.columnInFlight.set(key, pending)
    try {
      return new Set(await pending)
    } finally {
      if (cache.columnInFlight.get(key) === pending) {
        cache.columnInFlight.delete(key)
      }
    }
  }
  return new Set(await pending)
}
