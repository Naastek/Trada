import { createHash } from 'node:crypto'
import { STOKA_USER_REFERENCE_CONTRACT, stokaUserReferenceDiscoveryFromSql, stokaUserReferenceContractExpression } from './delete-auth-user.stoka-contract.mjs'

function normalizeAuthUserId(authUserId) {
  const normalized = String(authUserId ?? '').trim()
  if (!normalized) {
    throw new Error('--auth-user-id is required')
  }
  if (!normalized.startsWith('auth-user-')) {
    throw new Error('--auth-user-id must start with auth-user-')
  }
  return normalized
}

function pgLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

function stokaAuthSqlExpression(authUserId) {
  return authUserId ? pgLiteral(normalizeAuthUserId(authUserId)) : ":'auth_user_id'"
}

export function pseudonymizedAuthUserId(authUserId) {
  const normalized = normalizeAuthUserId(authUserId)
  const digest = createHash('sha256').update(normalized).digest('hex').slice(0, 16)
  return `auth-user-deleted-${digest}`
}

function stokaPseudonymSqlExpression(authUserId) {
  return authUserId ? pgLiteral(pseudonymizedAuthUserId(authUserId)) : ":'pseudonym_auth_user_id'"
}

function stokaOperationLogPredicate(authExpr) {
  return `(
    user_id in (select id from target)
    or pg_temp.trada_jsonb_contains_identity(old_value, ${authExpr})
    or pg_temp.trada_jsonb_contains_identity(new_value, ${authExpr})
    or strpos(coalesce(reason, ''), ${authExpr}) > 0
    or pg_temp.trada_jsonb_contains_identity(old_value, (select id from target limit 1))
    or pg_temp.trada_jsonb_contains_identity(new_value, (select id from target limit 1))
    or strpos(coalesce(reason, ''), (select id from target limit 1)) > 0
    or exists (
      select 1 from target
      where (
        target.username <> '' and (
          pg_temp.trada_jsonb_contains_identity(operation_logs.old_value, target.username)
          or pg_temp.trada_jsonb_contains_identity(operation_logs.new_value, target.username)
          or strpos(coalesce(operation_logs.reason, ''), target.username) > 0
        )
      ) or (
        target.display_name <> '' and (
          pg_temp.trada_jsonb_contains_identity(operation_logs.old_value, target.display_name)
          or pg_temp.trada_jsonb_contains_identity(operation_logs.new_value, target.display_name)
          or strpos(coalesce(operation_logs.reason, ''), target.display_name) > 0
        )
      )
    )
  )`
}

function stokaRetiredModelAuditPredicate(authExpr, payloadExpr = 'payload') {
  return `(
    pg_temp.trada_jsonb_contains_identity(${payloadExpr}, ${authExpr})
    or pg_temp.trada_jsonb_contains_identity(${payloadExpr}, (select id from target limit 1))
    or exists (
      select 1 from target
      where (
        target.username <> ''
        and pg_temp.trada_jsonb_contains_identity(${payloadExpr}, target.username)
      ) or (
        target.display_name <> ''
        and pg_temp.trada_jsonb_contains_identity(${payloadExpr}, target.display_name)
      )
    )
  )`
}

function stokaOwnerPredicate(authExpr) {
  return `owner = ${authExpr}
    or owner in (select id from target)
    or owner in (select username from target)
    or owner in (select display_name from target)`
}

function stokaJsonRows(tableName, predicate, orderColumn = 'id') {
  return `(select coalesce(jsonb_agg(to_jsonb(row_value) order by row_value.${orderColumn}), '[]'::jsonb)
    from (select * from ${tableName} where ${predicate}) row_value)`
}

function stokaRetiredModelAuditJsonRows(predicate) {
  return `(select coalesce(jsonb_agg(
      to_jsonb(row_value)
      order by row_value.retirement_key, row_value.source_table, row_value.source_record_id
    ), '[]'::jsonb)
    from (select * from retired_model_audit where ${predicate}) row_value)`
}

function stokaTargetSnapshotExpression(authExpr) {
  const operationLogPredicate = stokaOperationLogPredicate(authExpr)
  const ownerPredicate = stokaOwnerPredicate(authExpr)
  return `(with target as (select * from users where auth_user_id = ${authExpr})
    select jsonb_build_object(
      'users', ${stokaJsonRows('users', `auth_user_id = ${authExpr}`)},
      'user_customer_scopes', ${stokaJsonRows('user_customer_scopes', 'user_id in (select id from target)')},
      'user_permission_overrides', ${stokaJsonRows('user_permission_overrides', 'user_id in (select id from target)')},
      'user_preferences', ${stokaJsonRows('user_preferences', 'user_id in (select id from target)', 'user_id')},
      'user_default_managed_customers', ${stokaJsonRows('user_default_managed_customers', 'user_id in (select id from target)')},
      'user_responsible_customers', ${stokaJsonRows('user_responsible_customers', 'user_id in (select id from target)')},
      'customer_plans', ${stokaJsonRows('customer_plans', 'created_by in (select id from target)')},
      'customer_plan_split_templates', ${stokaJsonRows('customer_plan_split_templates', 'created_by in (select id from target)')},
      'feishu_inventory_source_previews', ${stokaJsonRows('feishu_inventory_source_previews', 'actor_id in (select id from target)', 'token_hash')},
      'feishu_inventory_settings', ${stokaJsonRows('feishu_inventory_settings', 'updated_by in (select id from target)')},
      'inventory_matrix_warehouse_orders', ${stokaJsonRows('inventory_matrix_warehouse_orders', 'updated_by in (select id from target)')},
      'planning_customer_settings', ${stokaJsonRows('planning_customer_settings', 'updated_by in (select id from target)')},
      'planning_product_settings', ${stokaJsonRows('planning_product_settings', 'updated_by in (select id from target)')},
      'folio_business_snapshots', ${stokaJsonRows('folio_business_snapshots', 'captured_by in (select id from target)')},
      'actual_pickups', ${stokaJsonRows('actual_pickups', 'created_by in (select id from target) or cancelled_by in (select id from target)')},
      'inventory_snapshots', ${stokaJsonRows('inventory_snapshots', 'operator_id in (select id from target)')},
      'shipment_import_mappings', ${stokaJsonRows('shipment_import_mappings', 'updated_by in (select id from target)')},
      'shipment_schedule_snapshots', ${stokaJsonRows('shipment_schedule_snapshots', 'confirmed_by in (select id from target)')},
      'shipments', ${stokaJsonRows('shipments', 'inventory_reminder_notified_by in (select id from target) or inventory_entered_by in (select id from target)')},
      'calculation_runs', ${stokaJsonRows('calculation_runs', 'triggered_by in (select id from target)')},
      'allocations', ${stokaJsonRows('allocations', 'adjusted_by in (select id from target)')},
      'shortages', ${stokaJsonRows('shortages', ownerPredicate)},
      'alerts', ${stokaJsonRows('alerts', ownerPredicate)},
      'operation_logs', ${stokaJsonRows('operation_logs', operationLogPredicate)},
      'plan_amplification_receipts', ${stokaJsonRows('plan_amplification_receipts', 'user_id in (select id from target)', 'user_id')},
      'retired_model_audit', ${stokaRetiredModelAuditJsonRows(stokaRetiredModelAuditPredicate(authExpr))},
      'backup_files', ${stokaJsonRows('backup_files', 'created_by in (select id from target)')},
      'restore_jobs', ${stokaJsonRows('restore_jobs', 'requested_by in (select id from target)')},
      'platform_session_reauth_blocks', ${stokaJsonRows(
    'platform_session_reauth_blocks',
    `stoka_user_id in (select id from target) or platform_account_id = ${authExpr}`,
    'session_fingerprint',
  )}
    )::text)`
}

export function buildStokaTargetSnapshotSql(authUserId) {
  const authExpr = stokaAuthSqlExpression(authUserId)
  return `${stokaIdentityMatchFunctionSql()}
select 'target_snapshot', encode(convert_to(${stokaTargetSnapshotExpression(authExpr)}, 'UTF8'), 'base64');`
}

export function buildStokaSummarySql(authUserId) {
  const authExpr = stokaAuthSqlExpression(authUserId)
  const operationLogPredicate = stokaOperationLogPredicate(authExpr)
  const ownerPredicate = stokaOwnerPredicate(authExpr)
  return `
${stokaIdentityMatchFunctionSql()}
with target as (select * from users where auth_user_id = ${authExpr})
select 'users', count(*)::bigint from target
union all select 'user_customer_scopes', count(*)::bigint from user_customer_scopes where user_id in (select id from target)
union all select 'user_permission_overrides', count(*)::bigint from user_permission_overrides where user_id in (select id from target)
union all select 'user_preferences', count(*)::bigint from user_preferences where user_id in (select id from target)
union all select 'user_default_managed_customers', count(*)::bigint from user_default_managed_customers where user_id in (select id from target)
union all select 'user_responsible_customers', count(*)::bigint from user_responsible_customers where user_id in (select id from target)
union all select 'customer_plans_created_by', count(*)::bigint from customer_plans where created_by in (select id from target)
union all select 'customer_plan_split_templates_created_by', count(*)::bigint from customer_plan_split_templates where created_by in (select id from target)
union all select 'feishu_inventory_source_previews', count(*)::bigint from feishu_inventory_source_previews where actor_id in (select id from target)
union all select 'feishu_inventory_settings_updated_by', count(*)::bigint from feishu_inventory_settings where updated_by in (select id from target)
union all select 'inventory_matrix_warehouse_orders_updated_by', count(*)::bigint from inventory_matrix_warehouse_orders where updated_by in (select id from target)
union all select 'planning_customer_settings_updated_by', count(*)::bigint from planning_customer_settings where updated_by in (select id from target)
union all select 'planning_product_settings_updated_by', count(*)::bigint from planning_product_settings where updated_by in (select id from target)
union all select 'folio_business_snapshots_captured_by', count(*)::bigint from folio_business_snapshots where captured_by in (select id from target)
union all select 'actual_pickups_created_by', count(*)::bigint from actual_pickups where created_by in (select id from target)
union all select 'actual_pickups_cancelled_by', count(*)::bigint from actual_pickups where cancelled_by in (select id from target)
union all select 'inventory_snapshots_operator_id', count(*)::bigint from inventory_snapshots where operator_id in (select id from target)
union all select 'shipment_import_mappings_updated_by', count(*)::bigint from shipment_import_mappings where updated_by in (select id from target)
union all select 'shipment_schedule_snapshots_confirmed_by', count(*)::bigint from shipment_schedule_snapshots where confirmed_by in (select id from target)
union all select 'shipments_inventory_reminder_notified_by', count(*)::bigint from shipments where inventory_reminder_notified_by in (select id from target)
union all select 'shipments_inventory_entered_by', count(*)::bigint from shipments where inventory_entered_by in (select id from target)
union all select 'calculation_runs_triggered_by', count(*)::bigint from calculation_runs where triggered_by in (select id from target)
union all select 'allocations_adjusted_by', count(*)::bigint from allocations where adjusted_by in (select id from target)
union all select 'shortages_owner', count(*)::bigint from shortages where ${ownerPredicate}
union all select 'alerts_owner', count(*)::bigint from alerts where ${ownerPredicate}
union all select 'operation_logs', count(*)::bigint from operation_logs where ${operationLogPredicate}
union all select 'plan_amplification_receipts', count(*)::bigint from plan_amplification_receipts where user_id in (select id from target)
union all select 'retired_model_audit', count(*)::bigint from retired_model_audit where ${stokaRetiredModelAuditPredicate(authExpr)}
union all select 'backup_files_created_by', count(*)::bigint from backup_files where created_by in (select id from target)
union all select 'restore_jobs_requested_by', count(*)::bigint from restore_jobs where requested_by in (select id from target)
union all select 'platform_session_reauth_blocks', count(*)::bigint from platform_session_reauth_blocks where stoka_user_id in (select id from target) or platform_account_id = ${authExpr}
order by 1;
`
}

function stokaIdentityMatchFunctionSql() {
  return `
create or replace function pg_temp.trada_jsonb_contains_identity(
  input_value jsonb,
  identity_text text
) returns boolean
language plpgsql
immutable
as $trada_contains_identity$
declare
  contains_identity boolean;
begin
  if input_value is null or identity_text is null or identity_text = '' then return false; end if;
  case jsonb_typeof(input_value)
    when 'object' then
      select coalesce(bool_or(
        strpos(entry.key, identity_text) > 0
        or pg_temp.trada_jsonb_contains_identity(entry.value, identity_text)
      ), false) into contains_identity
      from jsonb_each(input_value) as entry;
      return contains_identity;
    when 'array' then
      select coalesce(bool_or(
        pg_temp.trada_jsonb_contains_identity(item.value, identity_text)
      ), false) into contains_identity
      from jsonb_array_elements(input_value) as item;
      return contains_identity;
    when 'string' then
      return strpos(input_value #>> '{}', identity_text) > 0;
    else
      return false;
  end case;
end
$trada_contains_identity$;
`
}

function stokaIdentityScrubFunctionsSql() {
  return `
create or replace function pg_temp.trada_scrub_identity_text(
  input_value text,
  target_auth_user_id text,
  target_pseudonym text,
  target_local_user_id text,
  target_username text,
  target_display_name text
) returns text
language plpgsql
immutable
as $trada_scrub_text$
declare
  scrubbed text := input_value;
begin
  if scrubbed is null then return null; end if;
  if target_auth_user_id is not null and target_auth_user_id <> '' then
    scrubbed := replace(scrubbed, target_auth_user_id, target_pseudonym);
  end if;
  if target_local_user_id is not null and target_local_user_id <> '' then
    scrubbed := replace(scrubbed, target_local_user_id, target_pseudonym);
  end if;
  if target_display_name is not null and target_display_name <> '' then
    scrubbed := replace(scrubbed, target_display_name, '已删除账号');
  end if;
  if target_username is not null and target_username <> '' then
    scrubbed := replace(scrubbed, target_username, '');
  end if;
  return scrubbed;
end
$trada_scrub_text$;

create or replace function pg_temp.trada_scrub_identity_jsonb(
  input_value jsonb,
  target_auth_user_id text,
  target_pseudonym text,
  target_local_user_id text,
  target_username text,
  target_display_name text
) returns jsonb
language plpgsql
immutable
as $trada_scrub_jsonb$
declare
  scrubbed jsonb;
begin
  if input_value is null then return null; end if;
  case jsonb_typeof(input_value)
    when 'object' then
      select coalesce(
        jsonb_object_agg(
          pg_temp.trada_scrub_identity_text(
            entry.key,
            target_auth_user_id,
            target_pseudonym,
            target_local_user_id,
            target_username,
            target_display_name
          ),
          pg_temp.trada_scrub_identity_jsonb(
            entry.value,
            target_auth_user_id,
            target_pseudonym,
            target_local_user_id,
            target_username,
            target_display_name
          )
        ),
        '{}'::jsonb
      ) into scrubbed
      from jsonb_each(input_value) as entry;
      return scrubbed;
    when 'array' then
      select coalesce(
        jsonb_agg(
          pg_temp.trada_scrub_identity_jsonb(
            item.value,
            target_auth_user_id,
            target_pseudonym,
            target_local_user_id,
            target_username,
            target_display_name
          ) order by item.ordinality
        ),
        '[]'::jsonb
      ) into scrubbed
      from jsonb_array_elements(input_value) with ordinality as item(value, ordinality);
      return scrubbed;
    when 'string' then
      return to_jsonb(pg_temp.trada_scrub_identity_text(
        input_value #>> '{}',
        target_auth_user_id,
        target_pseudonym,
        target_local_user_id,
        target_username,
        target_display_name
      ));
    else
      return input_value;
  end case;
end
$trada_scrub_jsonb$;
`
}

export function buildStokaOperationLogScrubSql() {
  return `
with target as (
  select id, username, display_name
  from users where auth_user_id = current_setting('trada.auth_user_id')
),
updated as (
  update operation_logs
  set user_id = case
        when operation_logs.user_id = target.id then null
        else operation_logs.user_id
      end,
      old_value = pg_temp.trada_scrub_identity_jsonb(
        old_value,
        current_setting('trada.auth_user_id'),
        current_setting('trada.pseudonym_auth_user_id'),
        target.id,
        target.username,
        target.display_name
      ),
      new_value = pg_temp.trada_scrub_identity_jsonb(
        new_value,
        current_setting('trada.auth_user_id'),
        current_setting('trada.pseudonym_auth_user_id'),
        target.id,
        target.username,
        target.display_name
      ),
      reason = pg_temp.trada_scrub_identity_text(
        reason,
        current_setting('trada.auth_user_id'),
        current_setting('trada.pseudonym_auth_user_id'),
        target.id,
        target.username,
        target.display_name
      )
  from target
  where operation_logs.user_id = target.id
     or pg_temp.trada_jsonb_contains_identity(operation_logs.old_value, current_setting('trada.auth_user_id'))
     or pg_temp.trada_jsonb_contains_identity(operation_logs.new_value, current_setting('trada.auth_user_id'))
     or strpos(coalesce(operation_logs.reason, ''), current_setting('trada.auth_user_id')) > 0
     or pg_temp.trada_jsonb_contains_identity(operation_logs.old_value, target.id)
     or pg_temp.trada_jsonb_contains_identity(operation_logs.new_value, target.id)
     or strpos(coalesce(operation_logs.reason, ''), target.id) > 0
     or (
       target.username <> '' and (
         pg_temp.trada_jsonb_contains_identity(operation_logs.old_value, target.username)
         or pg_temp.trada_jsonb_contains_identity(operation_logs.new_value, target.username)
         or strpos(coalesce(operation_logs.reason, ''), target.username) > 0
       )
     )
     or (
       target.display_name <> '' and (
         pg_temp.trada_jsonb_contains_identity(operation_logs.old_value, target.display_name)
         or pg_temp.trada_jsonb_contains_identity(operation_logs.new_value, target.display_name)
         or strpos(coalesce(operation_logs.reason, ''), target.display_name) > 0
       )
     )
  returning 1
)
select 'operation_logs', count(*)::bigint from updated;

with updated as (
  update operation_logs
  set old_value = pg_temp.trada_scrub_identity_jsonb(
        old_value,
        current_setting('trada.auth_user_id'),
        current_setting('trada.pseudonym_auth_user_id'),
        null,
        null,
        null
      ),
      new_value = pg_temp.trada_scrub_identity_jsonb(
        new_value,
        current_setting('trada.auth_user_id'),
        current_setting('trada.pseudonym_auth_user_id'),
        null,
        null,
        null
      ),
      reason = pg_temp.trada_scrub_identity_text(
        reason,
        current_setting('trada.auth_user_id'),
        current_setting('trada.pseudonym_auth_user_id'),
        null,
        null,
        null
      )
  where pg_temp.trada_jsonb_contains_identity(old_value, current_setting('trada.auth_user_id'))
     or pg_temp.trada_jsonb_contains_identity(new_value, current_setting('trada.auth_user_id'))
     or strpos(coalesce(reason, ''), current_setting('trada.auth_user_id')) > 0
  returning 1
)
select 'operation_logs_residual_auth', count(*)::bigint from updated;
`
}

export function buildStokaRetiredModelAuditScrubSql() {
  return `
with target as (
  select id, username, display_name
  from users where auth_user_id = current_setting('trada.auth_user_id')
), updated as (
  update retired_model_audit
  set payload = pg_temp.trada_scrub_identity_jsonb(
        retired_model_audit.payload,
        current_setting('trada.auth_user_id'),
        current_setting('trada.pseudonym_auth_user_id'),
        target.id,
        target.username,
        target.display_name
      )
  from target
  where pg_temp.trada_jsonb_contains_identity(
          retired_model_audit.payload,
          current_setting('trada.auth_user_id')
        )
     or pg_temp.trada_jsonb_contains_identity(retired_model_audit.payload, target.id)
     or (
       target.username <> ''
       and pg_temp.trada_jsonb_contains_identity(retired_model_audit.payload, target.username)
     )
     or (
       target.display_name <> ''
       and pg_temp.trada_jsonb_contains_identity(retired_model_audit.payload, target.display_name)
     )
  returning 1
)
select 'retired_model_audit', count(*)::bigint from updated;
`
}

export function buildStokaApplySql(authUserId, expectedTargetSnapshotBase64 = null) {
  const authExpr = stokaAuthSqlExpression(authUserId)
  const pseudonymExpr = stokaPseudonymSqlExpression(authUserId)
  const expectedSnapshotExpr = expectedTargetSnapshotBase64
    ? pgLiteral(expectedTargetSnapshotBase64)
    : ":'expected_target_snapshot'"
  return `
begin;
select set_config('trada.auth_user_id', ${authExpr}, true);
select set_config('trada.pseudonym_auth_user_id', ${pseudonymExpr}, true);
select set_config('trada.expected_target_snapshot', ${expectedSnapshotExpr}, true);

do $users_fk_contract_guard$
declare
  actual_contract text;
  expected_contract text := ${pgLiteral(STOKA_USER_REFERENCE_CONTRACT.join('|'))};
begin
  select ${stokaUserReferenceContractExpression()} into actual_contract
  ${stokaUserReferenceDiscoveryFromSql()};
  if actual_contract is distinct from expected_contract then
    raise exception 'Stoka users foreign-key schema changed outside the explicit account-erasure contract';
  end if;
end
$users_fk_contract_guard$;

${stokaIdentityMatchFunctionSql()}
${stokaIdentityScrubFunctionsSql()}

do $target_snapshot_guard$
declare
  actual_snapshot text;
  expected_snapshot text := convert_from(
    decode(current_setting('trada.expected_target_snapshot'), 'base64'),
    'UTF8'
  );
begin
  select ${stokaTargetSnapshotExpression("current_setting('trada.auth_user_id')")} into actual_snapshot;
  if actual_snapshot is distinct from expected_snapshot then
    raise exception 'Stoka target changed after the initial backup set; refusing account deletion';
  end if;
end
$target_snapshot_guard$;

${buildStokaOperationLogScrubSql()}
${buildStokaRetiredModelAuditScrubSql()}

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update customer_plans
  set created_by = null,
      updated_at = now()
  where created_by in (select id from target)
  returning 1
)
select 'customer_plans_created_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update customer_plan_split_templates
  set created_by = null,
      updated_at = now()
  where created_by in (select id from target)
  returning 1
)
select 'customer_plan_split_templates_created_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from feishu_inventory_source_previews
  where actor_id in (select id from target)
  returning 1
)
select 'feishu_inventory_source_previews', count(*)::bigint from deleted;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update feishu_inventory_settings
  set updated_by = null,
      updated_at = now()
  where updated_by in (select id from target)
  returning 1
)
select 'feishu_inventory_settings_updated_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update inventory_matrix_warehouse_orders
  set updated_by = null,
      updated_at = now()
  where updated_by in (select id from target)
  returning 1
)
select 'inventory_matrix_warehouse_orders_updated_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update planning_customer_settings
  set updated_by = null,
      updated_at = now()
  where updated_by in (select id from target)
  returning 1
)
select 'planning_customer_settings_updated_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update planning_product_settings
  set updated_by = null,
      updated_at = now()
  where updated_by in (select id from target)
  returning 1
)
select 'planning_product_settings_updated_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update folio_business_snapshots
  set captured_by = null
  where captured_by in (select id from target)
  returning 1
)
select 'folio_business_snapshots_captured_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update actual_pickups
  set created_by = null,
      cancelled_by = null
  where created_by in (select id from target)
     or cancelled_by in (select id from target)
  returning 1
)
select 'actual_pickups_user_refs', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update inventory_snapshots
  set operator_id = null
  where operator_id in (select id from target)
  returning 1
)
select 'inventory_snapshots_operator_id', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update shipment_import_mappings
  set updated_by = null,
      updated_at = now()
  where updated_by in (select id from target)
  returning 1
)
select 'shipment_import_mappings_updated_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update shipment_schedule_snapshots
  set confirmed_by = null
  where confirmed_by in (select id from target)
  returning 1
)
select 'shipment_schedule_snapshots_confirmed_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update shipments
  set inventory_reminder_notified_by = null,
      inventory_entered_by = null,
      updated_at = now()
  where inventory_reminder_notified_by in (select id from target)
     or inventory_entered_by in (select id from target)
  returning 1
)
select 'shipments_user_refs', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update calculation_runs
  set triggered_by = null
  where triggered_by in (select id from target)
  returning 1
)
select 'calculation_runs_triggered_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update allocations
  set adjusted_by = null
  where adjusted_by in (select id from target)
  returning 1
)
select 'allocations_adjusted_by', count(*)::bigint from updated;

with target as (
  select id, username, display_name
  from users where auth_user_id = current_setting('trada.auth_user_id')
), updated as (
  update shortages
  set owner = '已删除账号'
  where owner = current_setting('trada.auth_user_id')
     or owner in (select id from target)
     or owner in (select username from target)
     or owner in (select display_name from target)
  returning 1
)
select 'shortages_owner', count(*)::bigint from updated;

with target as (
  select id, username, display_name
  from users where auth_user_id = current_setting('trada.auth_user_id')
), updated as (
  update alerts
  set owner = '已删除账号'
  where owner = current_setting('trada.auth_user_id')
     or owner in (select id from target)
     or owner in (select username from target)
     or owner in (select display_name from target)
  returning 1
)
select 'alerts_owner', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from plan_amplification_receipts
  where user_id in (select id from target)
  returning 1
)
select 'plan_amplification_receipts', count(*)::bigint from deleted;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update backup_files
  set created_by = null
  where created_by in (select id from target)
  returning 1
)
select 'backup_files_created_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update restore_jobs
  set requested_by = null
  where requested_by in (select id from target)
  returning 1
)
select 'restore_jobs_requested_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from platform_session_reauth_blocks
  where stoka_user_id in (select id from target)
     or platform_account_id = current_setting('trada.auth_user_id')
  returning 1
)
select 'platform_session_reauth_blocks', count(*)::bigint from deleted;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from user_customer_scopes
  where user_id in (select id from target)
  returning 1
)
select 'user_customer_scopes', count(*)::bigint from deleted;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from user_permission_overrides
  where user_id in (select id from target)
  returning 1
)
select 'user_permission_overrides', count(*)::bigint from deleted;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from user_preferences
  where user_id in (select id from target)
  returning 1
)
select 'user_preferences', count(*)::bigint from deleted;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from user_default_managed_customers
  where user_id in (select id from target)
  returning 1
)
select 'user_default_managed_customers', count(*)::bigint from deleted;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from user_responsible_customers
  where user_id in (select id from target)
  returning 1
)
select 'user_responsible_customers', count(*)::bigint from deleted;

do $stoka_erasure_postcondition$
begin
  if exists (
    with target as (
      select id, username, display_name
      from users where auth_user_id = current_setting('trada.auth_user_id')
    )
    select 1 from user_customer_scopes where user_id in (select id from target)
    union all select 1 from user_permission_overrides where user_id in (select id from target)
    union all select 1 from user_preferences where user_id in (select id from target)
    union all select 1 from user_default_managed_customers where user_id in (select id from target)
    union all select 1 from user_responsible_customers where user_id in (select id from target)
    union all select 1 from customer_plans where created_by in (select id from target)
    union all select 1 from customer_plan_split_templates where created_by in (select id from target)
    union all select 1 from feishu_inventory_source_previews where actor_id in (select id from target)
    union all select 1 from feishu_inventory_settings where updated_by in (select id from target)
    union all select 1 from inventory_matrix_warehouse_orders where updated_by in (select id from target)
    union all select 1 from planning_customer_settings where updated_by in (select id from target)
    union all select 1 from planning_product_settings where updated_by in (select id from target)
    union all select 1 from folio_business_snapshots where captured_by in (select id from target)
    union all select 1 from actual_pickups where created_by in (select id from target) or cancelled_by in (select id from target)
    union all select 1 from inventory_snapshots where operator_id in (select id from target)
    union all select 1 from shipment_import_mappings where updated_by in (select id from target)
    union all select 1 from shipment_schedule_snapshots where confirmed_by in (select id from target)
    union all select 1 from shipments where inventory_reminder_notified_by in (select id from target) or inventory_entered_by in (select id from target)
    union all select 1 from calculation_runs where triggered_by in (select id from target)
    union all select 1 from allocations where adjusted_by in (select id from target)
    union all select 1 from shortages where ${stokaOwnerPredicate("current_setting('trada.auth_user_id')")}
    union all select 1 from alerts where ${stokaOwnerPredicate("current_setting('trada.auth_user_id')")}
    union all select 1 from operation_logs where ${stokaOperationLogPredicate("current_setting('trada.auth_user_id')")}
    union all select 1 from plan_amplification_receipts where user_id in (select id from target)
    union all select 1 from retired_model_audit where ${stokaRetiredModelAuditPredicate("current_setting('trada.auth_user_id')")}
    union all select 1 from backup_files where created_by in (select id from target)
    union all select 1 from restore_jobs where requested_by in (select id from target)
    union all select 1 from platform_session_reauth_blocks
      where stoka_user_id in (select id from target)
         or platform_account_id = current_setting('trada.auth_user_id')
    limit 1
  ) then
    raise exception 'Stoka account-erasure postcondition failed; retained target ownership remains';
  end if;
end
$stoka_erasure_postcondition$;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from users
  where id in (select id from target)
  returning 1
)
select 'users', count(*)::bigint from deleted;

do $stoka_user_deletion_postcondition$
begin
  if exists (select 1 from users where auth_user_id = current_setting('trada.auth_user_id')) then
    raise exception 'Stoka account-erasure postcondition failed; target user still exists';
  end if;
end
$stoka_user_deletion_postcondition$;

commit;
`
}

export { normalizeAuthUserId, pgLiteral, stokaAuthSqlExpression, stokaPseudonymSqlExpression }
