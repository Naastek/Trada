const STOKA_USER_REFERENCE_CONTRACT = Object.freeze([
  'public.actual_pickups.cancelled_by:YES:NO ACTION',
  'public.actual_pickups.created_by:YES:NO ACTION',
  'public.allocations.adjusted_by:YES:NO ACTION',
  'public.backup_files.created_by:YES:NO ACTION',
  'public.calculation_runs.triggered_by:YES:NO ACTION',
  'public.customer_plan_split_templates.created_by:YES:NO ACTION',
  'public.customer_plans.created_by:YES:NO ACTION',
  'public.feishu_inventory_settings.updated_by:YES:NO ACTION',
  'public.feishu_inventory_source_previews.actor_id:NO:CASCADE',
  'public.folio_business_snapshots.captured_by:YES:NO ACTION',
  'public.inventory_matrix_warehouse_orders.updated_by:YES:NO ACTION',
  'public.inventory_snapshots.operator_id:YES:NO ACTION',
  'public.operation_logs.user_id:YES:NO ACTION',
  'public.plan_amplification_receipts.user_id:NO:NO ACTION',
  'public.planning_customer_settings.updated_by:YES:NO ACTION',
  'public.planning_product_settings.updated_by:YES:NO ACTION',
  'public.platform_session_reauth_blocks.stoka_user_id:NO:NO ACTION',
  'public.restore_jobs.requested_by:YES:NO ACTION',
  'public.shipment_import_mappings.updated_by:YES:NO ACTION',
  'public.shipment_schedule_snapshots.confirmed_by:YES:NO ACTION',
  'public.shipments.inventory_entered_by:YES:NO ACTION',
  'public.shipments.inventory_reminder_notified_by:YES:NO ACTION',
  'public.user_customer_scopes.user_id:NO:CASCADE',
  'public.user_default_managed_customers.user_id:NO:CASCADE',
  'public.user_permission_overrides.user_id:NO:CASCADE',
  'public.user_preferences.user_id:NO:CASCADE',
  'public.user_responsible_customers.user_id:NO:CASCADE',
])
const STOKA_ERASURE_SUMMARY_KEYS = Object.freeze([
  'actual_pickups_cancelled_by',
  'actual_pickups_created_by',
  'alerts_owner',
  'allocations_adjusted_by',
  'backup_files_created_by',
  'calculation_runs_triggered_by',
  'customer_plan_split_templates_created_by',
  'customer_plans_created_by',
  'feishu_inventory_source_previews',
  'feishu_inventory_settings_updated_by',
  'folio_business_snapshots_captured_by',
  'inventory_matrix_warehouse_orders_updated_by',
  'inventory_snapshots_operator_id',
  'operation_logs',
  'plan_amplification_receipts',
  'planning_customer_settings_updated_by',
  'planning_product_settings_updated_by',
  'platform_session_reauth_blocks',
  'retired_model_audit',
  'restore_jobs_requested_by',
  'shipment_import_mappings_updated_by',
  'shipment_schedule_snapshots_confirmed_by',
  'shipments_inventory_entered_by',
  'shipments_inventory_reminder_notified_by',
  'shortages_owner',
  'user_customer_scopes',
  'user_default_managed_customers',
  'user_responsible_customers',
  'user_permission_overrides',
  'user_preferences',
  'users',
])

function stokaUserReferenceDiscoveryFromSql() {
  return `
    from information_schema.table_constraints tc
    join information_schema.key_column_usage kcu
      on tc.constraint_name = kcu.constraint_name
     and tc.constraint_schema = kcu.constraint_schema
    join information_schema.constraint_column_usage ccu
      on ccu.constraint_name = tc.constraint_name
     and ccu.constraint_schema = tc.constraint_schema
    join information_schema.columns cols
      on cols.table_schema = tc.table_schema
     and cols.table_name = tc.table_name
     and cols.column_name = kcu.column_name
    join information_schema.referential_constraints rc
      on rc.constraint_name = tc.constraint_name
     and rc.constraint_schema = tc.constraint_schema
    where tc.constraint_type = 'FOREIGN KEY'
      and ccu.table_schema = 'public'
      and ccu.table_name = 'users'
      and ccu.column_name = 'id'`
}

function stokaUserReferenceContractExpression() {
  return `coalesce(string_agg(
    tc.table_schema || '.' || tc.table_name || '.' || kcu.column_name || ':' ||
      cols.is_nullable || ':' || rc.delete_rule,
    '|' order by tc.table_schema, tc.table_name, kcu.column_name
  ), '')`
}

export function buildStokaUserReferenceContractSql() {
  return `select 'users_fk_contract', ${stokaUserReferenceContractExpression()}${stokaUserReferenceDiscoveryFromSql()};`
}

export function stokaUserReferenceContract() {
  return [...STOKA_USER_REFERENCE_CONTRACT]
}

export function assertStokaUserReferenceContract(serializedContract) {
  if (typeof serializedContract !== 'string') {
    throw new Error('Stoka users foreign-key contract query did not return a string')
  }
  const actual = serializedContract ? serializedContract.split('|') : []
  const expected = [...STOKA_USER_REFERENCE_CONTRACT]
  if (JSON.stringify(actual) === JSON.stringify(expected)) return true
  const unknown = actual.filter((reference) => !expected.includes(reference))
  const missing = expected.filter((reference) => !actual.includes(reference))
  const detail = [
    unknown.length ? `unknown: ${unknown.join(', ')}` : null,
    missing.length ? `missing: ${missing.join(', ')}` : null,
  ].filter(Boolean).join('; ')
  throw new Error(
    `Stoka users foreign-key schema changed outside the explicit account-erasure contract (${detail})`,
  )
}

export function assertStokaErasureSummary(summary, { requireErased = false } = {}) {
  const actualKeys = Object.keys(summary ?? {}).sort()
  const expectedKeys = [...STOKA_ERASURE_SUMMARY_KEYS].sort()
  if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) {
    throw new Error('Stoka account-erasure summary does not match the explicit ownership contract')
  }
  const invalid = Object.entries(summary).filter(
    ([_key, value]) => !Number.isSafeInteger(value) || value < 0,
  )
  if (invalid.length) throw new Error('Stoka account-erasure summary contains invalid counts')
  const residual = Object.entries(summary).filter(([_key, value]) => value !== 0)
  if (requireErased && residual.length) {
    throw new Error(
      `Stoka account-erasure postcondition failed; residual ownership remains in: ` +
      residual.map(([key]) => key).join(', '),
    )
  }
  return { erased: residual.length === 0 }
}

export { STOKA_USER_REFERENCE_CONTRACT, stokaUserReferenceDiscoveryFromSql, stokaUserReferenceContractExpression }
