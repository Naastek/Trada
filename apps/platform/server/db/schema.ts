export const PLATFORM_SCHEMA_SQL = `
pragma foreign_keys = on;

create table if not exists shared_accounts (
  id text primary key,
  username text not null unique,
  display_name text not null default '',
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
  revoked_at text
);

create table if not exists shared_password_aliases (
  account_id text not null references shared_accounts(id) on delete cascade,
  source_module text not null,
  password_hash text not null,
  created_at text not null,
  primary key (account_id, source_module, password_hash)
);

create index if not exists idx_shared_password_aliases_account_id
  on shared_password_aliases(account_id);

create table if not exists module_grants (
  account_id text not null references shared_accounts(id) on delete cascade,
  module_key text not null,
  enabled integer not null default 0,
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

create index if not exists idx_permission_debug_sessions_actor_module
  on permission_debug_sessions(actor_account_id, module_key);
`
