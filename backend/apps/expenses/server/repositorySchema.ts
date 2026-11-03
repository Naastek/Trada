import type { DatabaseSync } from 'node:sqlite'

export function ensureColumn(db: DatabaseSync, table: string, column: string, definition: string) {
  const columns = db.prepare(`pragma table_info(${table})`).all() as Array<{ name: string }>
  if (columns.some((entry) => entry.name === column)) return false
  db.exec(`alter table ${table} add column ${definition}`)
  return true
}
