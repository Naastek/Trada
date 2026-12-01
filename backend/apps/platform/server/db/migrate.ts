import { DatabaseSync } from 'node:sqlite'

import { PLATFORM_SCHEMA_SQL } from './schema.js'

interface TableInfoRow {
  name: string
}

function deviceNameFromUserAgent(userAgent: string): string {
  const platform = userAgent.match(/iPhone|iPad|Android|Windows|Macintosh|Linux/)?.[0]
  const browser = [
    [/Edg(?:A|iOS)?\//, 'Edge'],
    [/Firefox\/|FxiOS\//, 'Firefox'],
    [/Chrome\/|CriOS\//, 'Chrome'],
    [/Safari\//, 'Safari'],
  ] as const
  const browserName = browser.find(([pattern]) => pattern.test(userAgent))?.[1]
  return [platform === 'Macintosh' ? 'Mac' : platform, browserName].filter(Boolean).join(' · ') || ''
}

function ensureColumn(db: DatabaseSync, tableName: string, columnName: string, columnDefinition: string) {
  const columns = db.prepare(`pragma table_info(${tableName})`).all() as unknown as TableInfoRow[]

  if (columns.some((column) => column.name === columnName)) {
    return
  }

  db.exec(`alter table ${tableName} add column ${columnDefinition}`)
}

function backfillAccountLastLoginMetadata(db: DatabaseSync) {
  const marker = db
    .prepare("select marker_key from platform_bootstrap_markers where marker_key = 'backfill_account_last_login_v1'")
    .get()
  if (marker) return

  const hasAccounts = db.prepare('select 1 from shared_accounts limit 1').get()
  if (!hasAccounts) return

  db.exec('begin immediate')
  try {
    const markerAgain = db
      .prepare("select marker_key from platform_bootstrap_markers where marker_key = 'backfill_account_last_login_v1'")
      .get()
    if (markerAgain) {
      db.exec('commit')
      return
    }

    db.exec(`
      update shared_accounts
      set last_login_at = coalesce(
        last_login_at,
        (
          select max(ts) from (
            select max(created_at) as ts
            from platform_audit_logs
            where action = 'login_success' and actor_account_id = shared_accounts.id
            union all
            select max(created_at) as ts
            from shared_sessions
            where account_id = shared_accounts.id
          )
        )
      )
      where last_login_at is null;

      update shared_accounts
      set last_active_at = coalesce(
        last_active_at,
        (
          select max(ts) from (
            select shared_accounts.last_online_at as ts
            union all
            select shared_accounts.last_login_at as ts
            union all
            select max(coalesce(last_activity_at, created_at)) as ts
            from shared_sessions
            where account_id = shared_accounts.id
          )
        )
      )
      where last_active_at is null;
    `)

    // Best-effort backfill of last_login_device from trusted sessions or latest login_success userAgent
    const accountsWithoutDevice = db
      .prepare('select id from shared_accounts where last_login_at is not null and last_login_device is null')
      .all() as unknown as Array<{ id: string }>
    const latestTrustedSession = db.prepare(
      `select trusted_device_name
       from shared_sessions
       where account_id = ? and trusted_device_name is not null and trusted_device_name <> ''
       order by coalesce(last_activity_at, created_at) desc, created_at desc
       limit 1`,
    )
    const latestLoginAudit = db.prepare(
      `select detail_json
       from platform_audit_logs
       where action = 'login_success' and actor_account_id = ?
       order by created_at desc, id desc
       limit 1`,
    )
    const updateDevice = db.prepare(
      'update shared_accounts set last_login_device = ? where id = ? and last_login_device is null',
    )

    for (const row of accountsWithoutDevice) {
      const trustedRow = latestTrustedSession.get(row.id) as { trusted_device_name?: string } | undefined
      let device = trustedRow?.trusted_device_name?.trim() || ''
      if (!device) {
        const auditRow = latestLoginAudit.get(row.id) as { detail_json?: string } | undefined
        if (auditRow?.detail_json) {
          try {
            const parsed = JSON.parse(auditRow.detail_json) as { userAgent?: unknown }
            if (typeof parsed.userAgent === 'string' && parsed.userAgent.trim()) {
              device = deviceNameFromUserAgent(parsed.userAgent)
            }
          } catch {
            // ignore malformed JSON
          }
        }
      }
      if (device) {
        updateDevice.run(device, row.id)
      }
    }

    db.prepare(
      `insert into platform_bootstrap_markers(marker_key, outcome, completed_at)
       values('backfill_account_last_login_v1', 'completed', ?)`,
    ).run(new Date().toISOString())
    db.exec('commit')
  } catch (error) {
    try {
      db.exec('rollback')
    } catch {
      // ignore rollback failure
    }
    throw error
  }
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
  ensureColumn(db, 'shared_accounts', 'last_login_at', 'last_login_at text')
  ensureColumn(db, 'shared_accounts', 'last_active_at', 'last_active_at text')
  ensureColumn(db, 'shared_accounts', 'last_login_device', 'last_login_device text')
  db.exec(`
    create table if not exists platform_role_templates (
      id text primary key,
      name text not null unique,
      description text not null default '',
      module_grants_json text not null default '[]',
      module_roles_json text not null default '{}',
      module_permissions_json text not null default '{}',
      created_at text not null,
      updated_at text not null
    );
    create table if not exists user_table_views (
      account_id text not null references shared_accounts(id) on delete cascade,
      table_id text not null,
      schema_version integer not null default 1,
      state_json text not null,
      revision integer not null default 0,
      created_at text not null,
      updated_at text not null,
      primary key (account_id, table_id)
    );
    create index if not exists idx_user_table_views_account_updated
      on user_table_views(account_id, updated_at desc);
    create index if not exists idx_shared_accounts_manager on shared_accounts(manager_account_id);
    create index if not exists idx_shared_accounts_role_template on shared_accounts(role_template_id);
    create index if not exists idx_shared_accounts_last_online_at on shared_accounts(last_online_at);
    create index if not exists idx_shared_accounts_last_active_at on shared_accounts(last_active_at);
    create index if not exists idx_platform_audit_logs_action_actor_created
      on platform_audit_logs(action, actor_account_id, created_at desc);
  `)
  ensureColumn(db, 'platform_role_templates', 'module_permissions_json', "module_permissions_json text not null default '{}'")
  backfillAccountLastLoginMetadata(db)
}
