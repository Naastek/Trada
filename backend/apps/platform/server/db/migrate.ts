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
  ensureColumn(db, 'shared_accounts', 'manager_account_id', 'manager_account_id text')
  ensureColumn(db, 'shared_accounts', 'role_template_id', 'role_template_id text')
  ensureColumn(db, 'shared_accounts', 'in_org_tree', 'in_org_tree integer not null default 0')
  ensureColumn(db, 'shared_accounts', 'last_online_at', 'last_online_at text')
  db.exec(`
    create table if not exists platform_role_templates (
      id text primary key,
      name text not null unique,
      description text not null default '',
      module_grants_json text not null default '[]',
      module_roles_json text not null default '{}',
      created_at text not null,
      updated_at text not null
    );
    create index if not exists idx_shared_accounts_manager on shared_accounts(manager_account_id);
    create index if not exists idx_shared_accounts_role_template on shared_accounts(role_template_id);
    create index if not exists idx_shared_accounts_last_online_at on shared_accounts(last_online_at);
  `)
}
