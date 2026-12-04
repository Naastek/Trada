import type { DatabaseSync } from 'node:sqlite'
import { installCredentialArchive } from './feishuCredentialVersions.js'

export function initializeFeishuStorage(db: DatabaseSync) {
    db.exec(`
      pragma journal_mode = WAL;
      create table if not exists expenses_feishu_connections (
        id text primary key, name text not null, approval_name text not null default '', app_id text not null, encrypted_app_secret text not null,
        encrypted_verification_token text not null default '',
        tenant_key text not null default '', approval_code text not null, approval_definition_id text not null default '', oauth_redirect_url text not null,
        enabled integer not null default 1, submit_mode text not null default 'review', fields_json text not null,
        category_options_json text not null default '{}', revision integer not null default 1, updated_at text not null
      );
      create table if not exists expenses_feishu_identity_links (
        connection_id text not null, auth_user_id text not null, feishu_user_id text not null,
        feishu_user_name text not null default '', account_option_id text not null default '',
        encrypted_native_account_value text not null default '', native_account_source_instance_code text not null default '',
        native_account_sync_pending integer not null default 1,
        admin_managed integer not null default 0, updated_at text not null,
        primary key(connection_id, auth_user_id), unique(connection_id, feishu_user_id)
      );
      create table if not exists expenses_feishu_connection_drafts (
        auth_user_id text primary key, name text not null, approval_name text not null default '', app_id text not null,
        encrypted_app_secret text not null default '', encrypted_verification_token text not null default '', tenant_key text not null default '',
        approval_code text not null, approval_definition_id text not null default '', oauth_redirect_url text not null, enabled integer not null default 1,
        submit_mode text not null default 'review', fields_json text not null,
        category_options_json text not null default '{}', updated_at text not null
      );
      create table if not exists expenses_feishu_connection_drafts_v2 (
        connection_id text not null, auth_user_id text not null, name text not null, approval_name text not null default '', app_id text not null,
        encrypted_app_secret text not null default '', encrypted_verification_token text not null default '', tenant_key text not null default '',
        approval_code text not null, approval_definition_id text not null default '', oauth_redirect_url text not null, enabled integer not null default 1,
        submit_mode text not null default 'review', fields_json text not null,
        category_options_json text not null default '{}', updated_at text not null,
        primary key(connection_id, auth_user_id)
      );
      create table if not exists expenses_feishu_user_defaults (
        auth_user_id text primary key, connection_id text not null, updated_at text not null
      );
      create table if not exists expenses_feishu_integration_migrations (
        key text primary key, applied_at text not null
      );
      create table if not exists expenses_feishu_receipt_accounts (
        auth_user_id text primary key, encrypted_value text not null, updated_at text not null
      );
      create table if not exists expenses_feishu_user_workflow_defaults (
        auth_user_id text not null, connection_id text not null,
        company_option_id text not null default '', values_json text not null default '{}',
        updated_at text not null, primary key(auth_user_id, connection_id)
      );
      create table if not exists expenses_feishu_submissions (
        id text primary key, batch_id text not null, batch_updated_at text not null, owner_auth_user_id text not null,
        actor_username text not null default '', actor_display_name text not null default '',
        batch_title text not null default '', total_amount_cents integer not null default 0, invoice_count integer not null default 0,
        uuid text not null unique, status text not null, instance_code text not null default '', error_message text not null default '',
        audit_status text not null default 'pending', detail_pruned_at text not null default '',
        created_at text not null, updated_at text not null, unique(batch_id, batch_updated_at, owner_auth_user_id)
      );
      create index if not exists idx_expenses_feishu_submissions_owner on expenses_feishu_submissions(owner_auth_user_id, created_at desc);
      create table if not exists expenses_feishu_revisions (
        id text primary key, source_submission_id text not null, source_batch_id text not null default '', batch_id text not null unique, owner_auth_user_id text not null,
        connection_id text not null, approval_code text not null, instance_code text not null, task_id text not null,
        feishu_user_id text not null, serial_number text not null default '', return_reason text not null default '',
        batch_updated_at text not null default '', form_sha256 text not null default '', batch_title text not null default '', total_amount_cents integer not null default 0,
        invoice_count integer not null default 0, submitted_at text not null default '', status text not null, error_message text not null default '',
        created_at text not null, updated_at text not null, unique(source_submission_id, task_id)
      );
      create index if not exists idx_expenses_feishu_revisions_owner on expenses_feishu_revisions(owner_auth_user_id, created_at desc);
      create table if not exists expenses_feishu_events (
        id text primary key, instance_code text not null unique, applicant_feishu_user_id text not null default '',
        event_status text not null default '', status text not null, attempts integer not null default 0,
        error_message text not null default '', created_at text not null, updated_at text not null
      );
      create index if not exists idx_expenses_feishu_events_retry on expenses_feishu_events(status, updated_at);
      create table if not exists expenses_feishu_events_v2 (
        id text primary key, connection_id text not null, instance_code text not null,
        applicant_feishu_user_id text not null default '', event_status text not null default '',
        status text not null, attempts integer not null default 0, error_message text not null default '',
        created_at text not null, updated_at text not null,
        unique(connection_id, instance_code)
      );
      create index if not exists idx_expenses_feishu_events_v2_retry on expenses_feishu_events_v2(status, updated_at);
      create table if not exists expenses_feishu_verified_event_inbox (
        idempotency_key text primary key, event_id text not null, org_alias text not null,
        connection_id text not null, app_id text not null, tenant_key text not null,
        approval_code text not null, instance_code text not null, config_revision text not null,
        payload_sha256 text not null, queue_event_id text not null, received_at text not null
      );
      create table if not exists expenses_submission_files (
        id text primary key,
        submission_id text not null,
        batch_id text not null,
        owner_auth_user_id text not null,
        role text not null check(role in ('merged_pdf', 'workbook_xlsx')),
        original_filename text not null,
        stored_path text not null,
        stored_size_bytes integer not null default 0,
        media_type text not null,
        content_sha256 text not null,
        created_at text not null,
        unique(batch_id, role)
      );
      create index if not exists idx_expenses_submission_files_submission on expenses_submission_files(submission_id, role);
      create index if not exists idx_expenses_submission_files_owner on expenses_submission_files(owner_auth_user_id);
    `)
    installCredentialArchive(db)
    const connectionColumns = db.prepare('pragma table_info(expenses_feishu_connections)').all() as Array<{ name: string }>
    if (!connectionColumns.some((column) => column.name === 'revision')) db.exec('alter table expenses_feishu_connections add column revision integer not null default 1')
    if (!connectionColumns.some((column) => column.name === 'encrypted_verification_token')) db.exec("alter table expenses_feishu_connections add column encrypted_verification_token text not null default ''")
    if (!connectionColumns.some((column) => column.name === 'approval_definition_id')) db.exec("alter table expenses_feishu_connections add column approval_definition_id text not null default ''")
    if (!connectionColumns.some((column) => column.name === 'approval_name')) db.exec("alter table expenses_feishu_connections add column approval_name text not null default ''")
    const identityColumns = db.prepare('pragma table_info(expenses_feishu_identity_links)').all() as Array<{ name: string }>
    if (!identityColumns.some((column) => column.name === 'admin_managed')) db.exec('alter table expenses_feishu_identity_links add column admin_managed integer not null default 0')
    if (!identityColumns.some((column) => column.name === 'encrypted_native_account_value')) db.exec("alter table expenses_feishu_identity_links add column encrypted_native_account_value text not null default ''")
    if (!identityColumns.some((column) => column.name === 'native_account_source_instance_code')) db.exec("alter table expenses_feishu_identity_links add column native_account_source_instance_code text not null default ''")
    if (!identityColumns.some((column) => column.name === 'native_account_sync_pending')) db.exec('alter table expenses_feishu_identity_links add column native_account_sync_pending integer not null default 1')
    const draftColumns = db.prepare('pragma table_info(expenses_feishu_connection_drafts)').all() as Array<{ name: string }>
    if (!draftColumns.some((column) => column.name === 'encrypted_verification_token')) db.exec("alter table expenses_feishu_connection_drafts add column encrypted_verification_token text not null default ''")
    if (!draftColumns.some((column) => column.name === 'approval_definition_id')) db.exec("alter table expenses_feishu_connection_drafts add column approval_definition_id text not null default ''")
    if (!draftColumns.some((column) => column.name === 'approval_name')) db.exec("alter table expenses_feishu_connection_drafts add column approval_name text not null default ''")
    const draftV2Columns = db.prepare('pragma table_info(expenses_feishu_connection_drafts_v2)').all() as Array<{ name: string }>
    if (!draftV2Columns.some((column) => column.name === 'approval_name')) db.exec("alter table expenses_feishu_connection_drafts_v2 add column approval_name text not null default ''")
    const submissionColumns = db.prepare('pragma table_info(expenses_feishu_submissions)').all() as Array<{ name: string }>
    for (const column of ['approval_code', 'app_id', 'tenant_key']) {
      if (!submissionColumns.some((entry) => entry.name === column)) db.exec(`alter table expenses_feishu_submissions add column ${column} text not null default ''`)
    }
    if (!submissionColumns.some((column) => column.name === 'actor_username')) db.exec("alter table expenses_feishu_submissions add column actor_username text not null default ''")
    if (!submissionColumns.some((column) => column.name === 'actor_display_name')) db.exec("alter table expenses_feishu_submissions add column actor_display_name text not null default ''")
    if (!submissionColumns.some((column) => column.name === 'audit_status')) db.exec("alter table expenses_feishu_submissions add column audit_status text not null default 'pending'")
    if (!submissionColumns.some((column) => column.name === 'batch_title')) db.exec("alter table expenses_feishu_submissions add column batch_title text not null default ''")
    if (!submissionColumns.some((column) => column.name === 'total_amount_cents')) db.exec('alter table expenses_feishu_submissions add column total_amount_cents integer not null default 0')
    if (!submissionColumns.some((column) => column.name === 'invoice_count')) db.exec('alter table expenses_feishu_submissions add column invoice_count integer not null default 0')
    if (!submissionColumns.some((column) => column.name === 'connection_id')) db.exec("alter table expenses_feishu_submissions add column connection_id text not null default 'primary'")
    if (!submissionColumns.some((column) => column.name === 'connection_revision')) db.exec('alter table expenses_feishu_submissions add column connection_revision integer not null default 1')
    if (!submissionColumns.some((column) => column.name === 'connection_name')) db.exec("alter table expenses_feishu_submissions add column connection_name text not null default ''")
    if (!submissionColumns.some((column) => column.name === 'detail_pruned_at')) db.exec("alter table expenses_feishu_submissions add column detail_pruned_at text not null default ''")
    if (!submissionColumns.some((column) => column.name === 'feishu_user_id')) db.exec("alter table expenses_feishu_submissions add column feishu_user_id text not null default ''")
    if (!submissionColumns.some((column) => column.name === 'serial_number')) db.exec("alter table expenses_feishu_submissions add column serial_number text not null default ''")
    if (!submissionColumns.some((column) => column.name === 'return_task_id')) db.exec("alter table expenses_feishu_submissions add column return_task_id text not null default ''")
    if (!submissionColumns.some((column) => column.name === 'return_reason')) db.exec("alter table expenses_feishu_submissions add column return_reason text not null default ''")
    if (!submissionColumns.some((column) => column.name === 'archive_summary_json')) db.exec("alter table expenses_feishu_submissions add column archive_summary_json text not null default ''")
    const revisionColumns = db.prepare('pragma table_info(expenses_feishu_revisions)').all() as Array<{ name: string }>
    if (!revisionColumns.some((column) => column.name === 'source_batch_id')) db.exec("alter table expenses_feishu_revisions add column source_batch_id text not null default ''")
    if (!revisionColumns.some((column) => column.name === 'batch_title')) db.exec("alter table expenses_feishu_revisions add column batch_title text not null default ''")
    if (!revisionColumns.some((column) => column.name === 'total_amount_cents')) db.exec('alter table expenses_feishu_revisions add column total_amount_cents integer not null default 0')
    if (!revisionColumns.some((column) => column.name === 'invoice_count')) db.exec('alter table expenses_feishu_revisions add column invoice_count integer not null default 0')
    if (!revisionColumns.some((column) => column.name === 'submitted_at')) db.exec("alter table expenses_feishu_revisions add column submitted_at text not null default ''")
    if (!revisionColumns.some((column) => column.name === 'form_sha256')) db.exec("alter table expenses_feishu_revisions add column form_sha256 text not null default ''")
    db.exec(`
      insert or ignore into expenses_feishu_connection_drafts_v2(
        connection_id,auth_user_id,name,approval_name,app_id,encrypted_app_secret,encrypted_verification_token,tenant_key,
        approval_code,approval_definition_id,oauth_redirect_url,enabled,submit_mode,fields_json,category_options_json,updated_at
      )
      select 'primary',auth_user_id,name,approval_name,app_id,encrypted_app_secret,encrypted_verification_token,tenant_key,
        approval_code,approval_definition_id,oauth_redirect_url,enabled,submit_mode,fields_json,category_options_json,updated_at
      from expenses_feishu_connection_drafts
      where not exists (select 1 from expenses_feishu_integration_migrations where key='connection-drafts-v2');
      insert or ignore into expenses_feishu_integration_migrations(key,applied_at)
      values('connection-drafts-v2',datetime('now'));
      insert or ignore into expenses_feishu_events_v2(
        id,connection_id,instance_code,applicant_feishu_user_id,event_status,status,attempts,error_message,created_at,updated_at
      )
      select id,'primary',instance_code,applicant_feishu_user_id,event_status,status,attempts,error_message,created_at,updated_at
      from expenses_feishu_events
      where not exists (select 1 from expenses_feishu_integration_migrations where key='events-v2');
      insert or ignore into expenses_feishu_integration_migrations(key,applied_at)
      values('events-v2',datetime('now'));
      update expenses_feishu_submissions
      set connection_name=coalesce((select name from expenses_feishu_connections where id=expenses_feishu_submissions.connection_id),'')
      where connection_name='';
    `)
}
