// Preserve published CREATE definitions; new fields belong in migrate.ts.
export const PLATFORM_SCHEMA_SQL = `
pragma foreign_keys = on;

create table if not exists shared_accounts (
  id text primary key,
  username text not null unique,
  display_name text not null default '',
  platform_display_label text not null default '',
  password_hash text not null,
  status text not null check (status in ('active', 'disabled')),
  is_platform_admin integer not null default 0,
  must_change_password integer not null default 0,
  created_at text not null,
  updated_at text not null
);

create table if not exists shared_sessions (
  id text primary key,
  account_id text not null references shared_accounts(id) on delete cascade,
  token_hash text not null unique,
  created_at text not null,
  last_activity_at text not null,
  expires_at text not null,
  revoked_at text,
  trusted_device_name text
);

create table if not exists module_grants (
  account_id text not null references shared_accounts(id) on delete cascade,
  module_key text not null,
  enabled integer not null default 0,
  display_label text not null default '',
  created_at text not null,
  updated_at text not null,
  primary key (account_id, module_key)
);

create table if not exists platform_audit_logs (
  id text primary key,
  actor_account_id text not null,
  target_account_id text,
  action text not null,
  module_key text,
  detail_json text not null default '{}',
  created_at text not null
);

create table if not exists permission_debug_sessions (
  id text primary key,
  actor_account_id text not null references shared_accounts(id) on delete cascade,
  target_account_id text not null references shared_accounts(id) on delete cascade,
  module_key text not null,
  token_hash text not null unique,
  created_at text not null,
  expires_at text not null,
  revoked_at text
);

create table if not exists readonly_preview_sessions (
  id text primary key,
  actor_account_id text not null references shared_accounts(id) on delete cascade,
  target_account_id text not null references shared_accounts(id) on delete cascade,
  login_session_id text not null references shared_sessions(id) on delete cascade,
  token_hash text not null unique,
  created_at text not null,
  expires_at text not null,
  revoked_at text,
  check (actor_account_id <> target_account_id)
);

create index if not exists idx_readonly_preview_login on readonly_preview_sessions(login_session_id);

create table if not exists platform_bootstrap_markers (
  marker_key text primary key,
  outcome text not null,
  completed_at text not null
);

create table if not exists login_throttle_buckets (
  scope text not null,
  key_hash text not null,
  failure_count integer not null,
  window_started_at text not null,
  locked_until text,
  updated_at text not null,
  primary key (scope, key_hash)
);

create index if not exists idx_login_throttle_buckets_updated_at
  on login_throttle_buckets(updated_at);

create table if not exists platform_mfa_login_challenges (
  id text primary key,
  account_id text not null references shared_accounts(id) on delete cascade,
  token_hash text not null unique,
  created_at text not null,
  expires_at text not null,
  failed_attempts integer not null default 0,
  consumed_at text
);

create index if not exists idx_platform_mfa_challenges_account
  on platform_mfa_login_challenges(account_id, expires_at);

create index if not exists idx_permission_debug_sessions_actor_module
  on permission_debug_sessions(actor_account_id, module_key);
`
