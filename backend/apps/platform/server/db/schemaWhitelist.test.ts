import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'

import { migratePlatformDatabase } from './migrate.js'

/**
 * M5: Exact SQLite schema whitelist for PassAuth (platform).
 * PassAuth stores ONLY shared accounts, sessions, module grants, role templates/org tree,
 * audit logs, MFA/throttling, debug/read-only preview sessions, and user UI preferences.
 * Any unauthorized business-domain table or column immediately fails this test.
 */
const ALLOWED_PASSAUTH_SCHEMA: Record<string, readonly string[]> = {
  login_throttle_buckets: ['failure_count', 'key_hash', 'locked_until', 'scope', 'updated_at', 'window_started_at'],
  module_grants: ['account_id', 'created_at', 'display_label', 'enabled', 'module_key', 'updated_at'],
  permission_debug_sessions: ['actor_account_id', 'created_at', 'expires_at', 'id', 'module_key', 'revoked_at', 'target_account_id', 'token_hash'],
  platform_audit_logs: ['action', 'actor_account_id', 'created_at', 'detail_json', 'id', 'module_key', 'target_account_id'],
  platform_bootstrap_markers: ['completed_at', 'marker_key', 'outcome'],
  platform_mfa_login_challenges: ['account_id', 'consumed_at', 'created_at', 'expires_at', 'failed_attempts', 'id', 'token_hash'],
  platform_role_templates: ['created_at', 'description', 'id', 'module_grants_json', 'module_permissions_json', 'module_roles_json', 'name', 'updated_at'],
  readonly_preview_sessions: ['actor_account_id', 'created_at', 'expires_at', 'id', 'login_session_id', 'revoked_at', 'target_account_id', 'token_hash'],
  shared_accounts: [
    'created_at',
    'display_name',
    'id',
    'in_org_tree',
    'is_platform_admin',
    'last_active_at',
    'last_login_at',
    'last_login_device',
    'last_online_at',
    'manager_account_id',
    'mfa_enabled_at',
    'mfa_last_totp_counter',
    'mfa_recovery_code_hashes_json',
    'mfa_secret_ciphertext',
    'must_change_password',
    'password_hash',
    'platform_display_label',
    'role_template_id',
    'status',
    'theme_preference',
    'theme_revision',
    'updated_at',
    'username',
  ],
  shared_sessions: ['account_id', 'created_at', 'expires_at', 'id', 'last_activity_at', 'revoked_at', 'token_hash', 'trusted_device_name'],
  user_table_views: ['account_id', 'created_at', 'revision', 'schema_version', 'state_json', 'table_id', 'updated_at'],
}

describe('PassAuth SQLite schema whitelist (M5)', () => {
  it('contains only the exact approved platform tables and columns with zero business-domain fields', () => {
    const db = new DatabaseSync(':memory:')
    try {
      migratePlatformDatabase(db)

      const tables = (
        db
          .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name asc")
          .all() as Array<{ name: string }>
      ).map((row) => row.name)

      expect(tables).toEqual(Object.keys(ALLOWED_PASSAUTH_SCHEMA).sort())

      for (const tableName of tables) {
        const columns = (
          db.prepare(`pragma table_info(${tableName})`).all() as Array<{ name: string }>
        )
          .map((row) => row.name)
          .sort()

        expect(columns, `Unexpected column drift in PassAuth table ${tableName}`).toEqual(
          [...ALLOWED_PASSAUTH_SCHEMA[tableName]!].sort(),
        )
      }
    } finally {
      db.close()
    }
  })
})
