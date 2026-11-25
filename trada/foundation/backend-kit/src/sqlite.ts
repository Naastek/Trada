import { DatabaseSync } from 'node:sqlite'

export interface OpenTradaSqliteOptions {
  readOnly?: boolean
  wal?: boolean
  busyTimeoutMs?: number
  foreignKeys?: boolean
}

export interface ConfigureTradaSqliteOptions extends OpenTradaSqliteOptions {
  isMemory?: boolean
}

export function configureTradaSqlite(
  db: DatabaseSync,
  options: ConfigureTradaSqliteOptions = {},
): DatabaseSync {
  const readOnly = options.readOnly === true
  const isMemory = options.isMemory === true
  const wal = options.wal ?? true
  const busyTimeoutMs = options.busyTimeoutMs ?? 5000
  const foreignKeys = options.foreignKeys ?? true

  if (Number.isInteger(busyTimeoutMs) && busyTimeoutMs >= 0) {
    db.exec(`pragma busy_timeout = ${busyTimeoutMs};`)
  }
  if (!readOnly && !isMemory && wal) {
    db.exec('pragma journal_mode = WAL;')
  }
  if (foreignKeys) {
    db.exec('pragma foreign_keys = ON;')
  } else if (options.foreignKeys === false) {
    db.exec('pragma foreign_keys = OFF;')
  }
  return db
}

export function openTradaSqlite(
  sqlitePath: string,
  options: OpenTradaSqliteOptions = {},
): DatabaseSync {
  const db = options.readOnly
    ? new DatabaseSync(sqlitePath, { readOnly: true })
    : new DatabaseSync(sqlitePath)
  try {
    return configureTradaSqlite(db, {
      ...options,
      isMemory: sqlitePath === ':memory:',
    })
  } catch (error) {
    db.close()
    throw error
  }
}
