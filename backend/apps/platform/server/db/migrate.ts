import { DatabaseSync } from 'node:sqlite'

import { PLATFORM_SCHEMA_SQL } from './schema.js'

interface TableInfoRow {
  name: string
}

function ensureColumn(db: DatabaseSync, tableName: string, columnName: string, columnDefinition: string) {
  const columns = db.prepare(`pragma table_info(${tableName})`).all() as unknown as TableInfoRow[]

  if (columns.some((column) => column.name === columnName)) {
    return
  }

  db.exec(`alter table ${tableName} add column ${columnDefinition}`)
}

export function migratePlatformDatabase(db: DatabaseSync) {
  db.exec(PLATFORM_SCHEMA_SQL)
  db.exec('drop table if exists shared_password_aliases')
  ensureColumn(db, 'shared_accounts', 'display_name', "display_name text not null default ''")
  ensureColumn(db, 'shared_accounts', 'platform_display_label', "platform_display_label text not null default ''")
  ensureColumn(db, 'shared_accounts', 'must_change_password', 'must_change_password integer not null default 0')
  ensureColumn(db, 'shared_accounts', 'theme_preference', "theme_preference text not null default 'turquoise'")
  ensureColumn(db, 'shared_accounts', 'theme_revision', 'theme_revision integer not null default 0')
  ensureColumn(db, 'shared_accounts', 'mfa_secret_ciphertext', 'mfa_secret_ciphertext text')
  ensureColumn(db, 'shared_accounts', 'mfa_enabled_at', 'mfa_enabled_at text')
  ensureColumn(db, 'shared_accounts', 'mfa_last_totp_counter', 'mfa_last_totp_counter integer')
  ensureColumn(db, 'shared_accounts', 'mfa_recovery_code_hashes_json', "mfa_recovery_code_hashes_json text not null default '[]'")
  ensureColumn(db, 'shared_sessions', 'last_activity_at', 'last_activity_at text')
  ensureColumn(db, 'shared_sessions', 'trusted_device_name', 'trusted_device_name text')
  ensureColumn(db, 'module_grants', 'display_label', "display_label text not null default ''")
}
