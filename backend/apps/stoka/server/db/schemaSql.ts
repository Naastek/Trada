export const schemaSql = `
CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY,
  username text NOT NULL UNIQUE,
  auth_user_id text UNIQUE,
  display_name text NOT NULL,
  role text NOT NULL,
  password_hash text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
  id text PRIMARY KEY,
  product_code text NOT NULL UNIQUE,
  product_name text NOT NULL,
  product_family text NOT NULL,
  specification text NOT NULL DEFAULT '10kg/箱',
  package_unit text NOT NULL DEFAULT '箱',
  package_quantity numeric(12,3),
  measure_unit text NOT NULL DEFAULT 'kg',
  specification_notes text NOT NULL DEFAULT '',
  box_weight_kg numeric(12,3) NOT NULL DEFAULT 10,
  base_unit text NOT NULL DEFAULT 'ton',
  box_conversion_rate numeric(12,3) NOT NULL,
  shelf_life_days integer,
  min_production_qty numeric(12,3),
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS product_units (
  id text PRIMARY KEY,
  kind text NOT NULL,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_units_kind_name_unique UNIQUE (kind, name)
);

CREATE TABLE IF NOT EXISTS pending_product_specifications (
  id text PRIMARY KEY,
  product_code text NOT NULL,
  product_name text NOT NULL,
  product_family text NOT NULL,
  specification text NOT NULL,
  specification_notes text NOT NULL DEFAULT '',
  package_unit text NOT NULL,
  package_quantity numeric(12,3) NOT NULL,
  measure_unit text NOT NULL,
  shelf_life_days integer,
  min_production_qty numeric(12,3),
  status text NOT NULL DEFAULT 'active',
  lifecycle text NOT NULL DEFAULT 'pending',
  promoted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pending_product_specifications_lifecycle_check CHECK (lifecycle in ('pending', 'promoted', 'deleted'))
);
CREATE UNIQUE INDEX IF NOT EXISTS pending_product_specifications_active_code_unique ON pending_product_specifications(product_code) WHERE lifecycle = 'pending';

CREATE TABLE IF NOT EXISTS customers (
  id text PRIMARY KEY,
  customer_code text NOT NULL UNIQUE,
  customer_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_customer_scopes (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_id text NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, customer_id)
);

CREATE TABLE IF NOT EXISTS user_permission_overrides (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission_key text NOT NULL,
  effect text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, permission_key),
  CHECK(effect IN ('allow', 'deny'))
);

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  default_customer_id text REFERENCES customers(id),
  default_all_customers boolean NOT NULL DEFAULT false,
  default_customer_selection_configured boolean NOT NULL DEFAULT false,
  default_plan_model text NOT NULL DEFAULT 'iso_week_linear',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_default_managed_customers (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_id text NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, customer_id)
);

CREATE TABLE IF NOT EXISTS user_responsible_customers (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_id text NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, customer_id)
);

CREATE TABLE IF NOT EXISTS product_customer_bindings (
  id text PRIMARY KEY,
  product_id text NOT NULL REFERENCES products(id),
  customer_id text NOT NULL REFERENCES customers(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(product_id, customer_id),
  UNIQUE(customer_id, product_id)
);

CREATE TABLE IF NOT EXISTS product_customer_substitutions (
  id text PRIMARY KEY,
  customer_id text NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  product_id text NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  substitute_product_id text NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  substitution_priority integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(customer_id, product_id, substitute_product_id),
  CHECK(product_id <> substitute_product_id)
);

CREATE TABLE IF NOT EXISTS warehouses (
  id text PRIMARY KEY,
  warehouse_code text NOT NULL UNIQUE,
  warehouse_name text NOT NULL,
  port_name text NOT NULL,
  region text NOT NULL,
  warehouse_type text NOT NULL DEFAULT '星双耀港口大仓',
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS customer_plans (
  id text PRIMARY KEY,
  customer_id text NOT NULL REFERENCES customers(id),
  product_id text NOT NULL REFERENCES products(id),
  plan_start_date date NOT NULL,
  plan_end_date date NOT NULL,
  total_qty_ton numeric(12,3) NOT NULL,
  total_box_qty integer NOT NULL,
  planning_buffer_pct numeric(6,2) NOT NULL DEFAULT 120,
  amplification_pct numeric(6,2) NOT NULL DEFAULT 100 CHECK (amplification_pct >= 100 AND amplification_pct <= 9999.99),
  amplification_revision integer NOT NULL DEFAULT 0 CHECK (amplification_revision >= 0),
  total_buffered_qty_ton numeric(12,3) NOT NULL,
  total_buffer_extra_qty_ton numeric(12,3) NOT NULL,
  source text NOT NULL DEFAULT 'manual',
  status text NOT NULL DEFAULT 'active',
  feishu_record_id text,
  created_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS customer_plan_splits (
  id text PRIMARY KEY,
  plan_id text NOT NULL REFERENCES customer_plans(id) ON DELETE CASCADE,
  customer_id text NOT NULL REFERENCES customers(id),
  warehouse_id text NOT NULL REFERENCES warehouses(id),
  product_id text NOT NULL REFERENCES products(id),
  split_qty_ton numeric(12,3) NOT NULL,
  split_box_qty integer NOT NULL,
  buffered_qty_ton numeric(12,3) NOT NULL,
  buffered_box_qty integer NOT NULL,
  buffer_extra_qty_ton numeric(12,3) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(plan_id, warehouse_id)
);

CREATE TABLE IF NOT EXISTS customer_plan_split_templates (
  id text PRIMARY KEY,
  customer_id text NOT NULL REFERENCES customers(id),
  template_name text NOT NULL,
  season_label text,
  status text NOT NULL DEFAULT 'active',
  created_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS customer_plan_split_template_lines (
  id text PRIMARY KEY,
  template_id text NOT NULL REFERENCES customer_plan_split_templates(id) ON DELETE CASCADE,
  customer_id text NOT NULL REFERENCES customers(id),
  warehouse_id text NOT NULL REFERENCES warehouses(id),
  split_ratio_pct numeric(6,2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(template_id, warehouse_id)
);

CREATE TABLE IF NOT EXISTS actual_pickups (
  id text PRIMARY KEY,
  customer_id text NOT NULL REFERENCES customers(id),
  warehouse_id text NOT NULL REFERENCES warehouses(id),
  product_id text NOT NULL REFERENCES products(id),
  outbound_date date NOT NULL,
  qty_ton numeric(12,3) NOT NULL,
  box_qty integer NOT NULL,
  status text NOT NULL DEFAULT 'posted',
  source text NOT NULL DEFAULT 'manual',
  feishu_record_id text,
  created_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  cancelled_by text REFERENCES users(id),
  cancelled_at timestamptz,
  remark text
);

CREATE TABLE IF NOT EXISTS business_calendar_days (
  date date PRIMARY KEY,
  kind text NOT NULL,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS parameters (
  key text PRIMARY KEY,
  value_json jsonb NOT NULL,
  label text NOT NULL,
  category text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS inventory_import_templates (
  id text PRIMARY KEY,
  name text NOT NULL UNIQUE,
  is_default boolean NOT NULL DEFAULT false,
  total_row_policy text NOT NULL CHECK(total_row_policy IN ('ignore', 'include')),
  sheet_product_mappings jsonb NOT NULL,
  warehouse_column text NOT NULL,
  quantity_column text NOT NULL,
  data_start_row integer NOT NULL CHECK(data_start_row >= 1),
  quantity_unit text NOT NULL CHECK(quantity_unit IN ('ton', 'kilogram')),
  warehouse_mappings jsonb NOT NULL,
  ignored_sheet_names jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS inventory_import_previews (
  token_hash text PRIMARY KEY,
  actor_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_sha256 text NOT NULL,
  template_id text NOT NULL REFERENCES inventory_import_templates(id) ON DELETE CASCADE,
  template_rule_digest text NOT NULL,
  balance_date date NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS inventories (
  id text PRIMARY KEY,
  warehouse_id text NOT NULL REFERENCES warehouses(id),
  product_id text NOT NULL REFERENCES products(id),
  on_hand_qty_ton numeric(12,3) NOT NULL DEFAULT 0,
  available_qty_ton numeric(12,3) NOT NULL DEFAULT 0,
  allocated_qty_ton numeric(12,3) NOT NULL DEFAULT 0,
  frozen_qty_ton numeric(12,3) NOT NULL DEFAULT 0,
  safety_stock_qty_ton numeric(12,3) NOT NULL DEFAULT 0,
  expiry_date date,
  balance_date date,
  update_source text NOT NULL DEFAULT 'manual',
  source_snapshot_id text,
  update_time timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'normal',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS inventory_snapshots (
  id text PRIMARY KEY,
  warehouse_id text NOT NULL REFERENCES warehouses(id),
  product_id text NOT NULL REFERENCES products(id),
  on_hand_qty_ton numeric(12,3) NOT NULL,
  allocated_qty_ton numeric(12,3) NOT NULL,
  frozen_qty_ton numeric(12,3) NOT NULL,
  safety_stock_qty_ton numeric(12,3) NOT NULL,
  balance_date date,
  snapshot_at timestamptz NOT NULL DEFAULT now(),
  superseded_at timestamptz,
  source text NOT NULL,
  source_snapshot_id text,
  operator_id text REFERENCES users(id),
  reason text,
  UNIQUE(warehouse_id, product_id, snapshot_at)
);

CREATE TABLE IF NOT EXISTS shipment_schedule_snapshots (
  id text PRIMARY KEY,
  snapshot_date date NOT NULL,
  schedule_year integer NOT NULL,
  template_id text NOT NULL,
  template_name text NOT NULL,
  template_rules jsonb NOT NULL,
  file_sha256 text NOT NULL,
  sheet_sources jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_document jsonb,
  is_current boolean NOT NULL DEFAULT false,
  confirmed_by text REFERENCES users(id),
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  CHECK(schedule_year BETWEEN 2000 AND 2100)
);

CREATE UNIQUE INDEX IF NOT EXISTS uniq_shipment_schedule_current_snapshot
  ON shipment_schedule_snapshots (is_current) WHERE is_current;
CREATE INDEX IF NOT EXISTS idx_shipment_schedule_snapshots_date
  ON shipment_schedule_snapshots (snapshot_date DESC, confirmed_at DESC);

CREATE TABLE IF NOT EXISTS shipment_schedule_lines (
  id text PRIMARY KEY,
  snapshot_id text NOT NULL REFERENCES shipment_schedule_snapshots(id),
  product_id text NOT NULL REFERENCES products(id),
  target_warehouse_id text NOT NULL REFERENCES warehouses(id),
  quantity_ton numeric(12,3) NOT NULL,
  schedule_year integer NOT NULL,
  schedule_week integer NOT NULL,
  available_date date NOT NULL,
  sheet_name text NOT NULL,
  row_number integer NOT NULL,
  column_name text NOT NULL,
  UNIQUE(snapshot_id, product_id, target_warehouse_id, schedule_year, schedule_week),
  CHECK(quantity_ton > 0),
  CHECK(schedule_week BETWEEN 1 AND 53),
  CHECK(schedule_year BETWEEN 2000 AND 2100),
  CHECK(extract(isodow FROM available_date) = 7)
);

CREATE INDEX IF NOT EXISTS idx_shipment_schedule_lines_available
  ON shipment_schedule_lines (snapshot_id, available_date, product_id, target_warehouse_id);

CREATE TABLE IF NOT EXISTS shipment_schedule_previews (
  token_hash text PRIMARY KEY,
  actor_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_sha256 text NOT NULL,
  template_id text NOT NULL REFERENCES inventory_import_templates(id) ON DELETE CASCADE,
  template_rule_digest text NOT NULL,
  snapshot_date date NOT NULL,
  schedule_year integer NOT NULL,
  current_snapshot_id text REFERENCES shipment_schedule_snapshots(id),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_shipment_schedule_previews_expires_at
  ON shipment_schedule_previews (expires_at);

CREATE TABLE IF NOT EXISTS feishu_inventory_settings (
  id text PRIMARY KEY,
  source_url text NOT NULL,
  source_rules jsonb,
  template_id text REFERENCES inventory_import_templates(id) ON DELETE SET NULL,
  revision text NOT NULL,
  document_title text,
  last_read_at timestamptz,
  last_read_status text,
  last_read_error text,
  last_sync_at timestamptz,
  last_sync_status text,
  last_sync_error text,
  last_snapshot_id text,
  updated_by text REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS feishu_inventory_previews (
  token_hash text PRIMARY KEY,
  actor_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  settings_revision text NOT NULL,
  credentials_digest text NOT NULL,
  source_sha256 text NOT NULL,
  source_revision integer NOT NULL,
  template_id text NOT NULL REFERENCES inventory_import_templates(id) ON DELETE CASCADE,
  template_rule_digest text NOT NULL,
  current_snapshot_id text REFERENCES shipment_schedule_snapshots(id),
  inventory_digest text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_feishu_inventory_previews_expires_at
  ON feishu_inventory_previews (expires_at);

CREATE TABLE IF NOT EXISTS feishu_inventory_source_previews (
  token_hash text PRIMARY KEY,
  actor_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  settings_revision text NOT NULL,
  credentials_digest text NOT NULL,
  source_sha256 text NOT NULL,
  source_revision integer NOT NULL,
  source_rules_digest text NOT NULL,
  current_snapshot_id text REFERENCES shipment_schedule_snapshots(id),
  inventory_digest text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_feishu_inventory_source_previews_expires_at
  ON feishu_inventory_source_previews (expires_at);

CREATE TABLE IF NOT EXISTS shipments (
  id text PRIMARY KEY,
  shipment_code text NOT NULL UNIQUE,
  product_id text NOT NULL REFERENCES products(id),
  quantity_ton numeric(12,3) NOT NULL,
  origin text,
  destination_port text NOT NULL,
  target_warehouse_id text NOT NULL REFERENCES warehouses(id),
  planned_production_date date,
  production_finish_date date,
  etd date,
  atd date,
  eta date,
  ata date,
  arrival_delay_days integer NOT NULL DEFAULT 0,
  customs_days integer NOT NULL DEFAULT 7,
  customs_inspection_days integer NOT NULL DEFAULT 0,
  ciq_days integer NOT NULL DEFAULT 0,
  port_to_warehouse_days integer NOT NULL DEFAULT 3,
  expected_arrival_date date,
  expected_customs_complete_date date,
  expected_customs_inspection_complete_date date,
  expected_ciq_certification_date date,
  expected_warehouse_date date,
  expected_available_date date NOT NULL,
  inventory_reminder_notified_at timestamptz,
  inventory_reminder_notified_by text REFERENCES users(id),
  inventory_entered_at timestamptz,
  inventory_entered_by text REFERENCES users(id),
  inventory_entry_snapshot_id text REFERENCES inventory_snapshots(id),
  status text NOT NULL DEFAULT 'planned',
  remark text,
  booking_no text,
  vessel_name text,
  import_source_key text,
  import_source_row_key text,
  import_source_metadata jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_shipments_import_source_row
  ON shipments (import_source_key, import_source_row_key)
  WHERE import_source_key IS NOT NULL AND import_source_row_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS shipment_import_mapping_revisions (
  source_key text PRIMARY KEY,
  revision integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS shipment_import_mappings (
  id text PRIMARY KEY,
  source_key text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('product', 'port')),
  source_value text NOT NULL,
  normalized_value text NOT NULL,
  resolution text NOT NULL CHECK (resolution IN ('mapped', 'ignored')),
  target_id text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text REFERENCES users(id),
  UNIQUE(source_key, kind, normalized_value)
);

CREATE INDEX IF NOT EXISTS idx_shipment_import_mappings_source
  ON shipment_import_mappings (source_key, kind, normalized_value);

CREATE TABLE IF NOT EXISTS calculation_runs (
  id text PRIMARY KEY,
  triggered_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  pinned boolean NOT NULL DEFAULT false,
  summary_json jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS allocations (
  id text PRIMARY KEY,
  calculation_run_id text NOT NULL REFERENCES calculation_runs(id),
  plan_model text NOT NULL DEFAULT 'iso_week_linear',
  demand_id text NOT NULL,
  customer_id text NOT NULL REFERENCES customers(id),
  product_id text NOT NULL REFERENCES products(id),
  source_type text NOT NULL,
  source_id text NOT NULL,
  source_warehouse_id text NOT NULL REFERENCES warehouses(id),
  required_date date NOT NULL,
  available_date date NOT NULL,
  allocated_qty_ton numeric(12,3) NOT NULL,
  shortage_qty_ton numeric(12,3) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'suggested',
  adjusted_by text REFERENCES users(id),
  adjustment_reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS shortages (
  id text PRIMARY KEY,
  calculation_run_id text NOT NULL REFERENCES calculation_runs(id),
  plan_model text NOT NULL DEFAULT 'iso_week_linear',
  demand_id text NOT NULL,
  customer_id text NOT NULL REFERENCES customers(id),
  warehouse_id text NOT NULL REFERENCES warehouses(id),
  product_id text NOT NULL REFERENCES products(id),
  demand_date date NOT NULL,
  required_qty_ton numeric(12,3) NOT NULL,
  allocated_qty_ton numeric(12,3) NOT NULL,
  shortage_qty_ton numeric(12,3) NOT NULL,
  affected_warehouse_id text REFERENCES warehouses(id),
  reason text NOT NULL,
  risk_level text NOT NULL,
  suggested_action text NOT NULL,
  owner text,
  status text NOT NULL DEFAULT 'open',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS alerts (
  id text PRIMARY KEY,
  calculation_run_id text REFERENCES calculation_runs(id),
  plan_model text NOT NULL DEFAULT 'iso_week_linear',
  alert_type text NOT NULL,
  risk_level text NOT NULL,
  customer_id text REFERENCES customers(id),
  warehouse_id text REFERENCES warehouses(id),
  product_id text REFERENCES products(id),
  affected_qty_ton numeric(12,3),
  affected_date date,
  reason text NOT NULL,
  suggested_action text NOT NULL,
  owner text,
  status text NOT NULL DEFAULT 'open',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS warehouse_replenishment_requirements (
  id text PRIMARY KEY,
  calculation_run_id text REFERENCES calculation_runs(id),
  plan_model text NOT NULL DEFAULT 'iso_week_linear',
  demand_id text,
  customer_id text NOT NULL REFERENCES customers(id),
  warehouse_id text NOT NULL REFERENCES warehouses(id),
  product_id text NOT NULL REFERENCES products(id),
  period_start date NOT NULL,
  period_end date NOT NULL,
  required_qty_ton numeric(12,3) NOT NULL,
  reserved_qty_ton numeric(12,3) NOT NULL DEFAULT 0,
  shortage_qty_ton numeric(12,3) NOT NULL DEFAULT 0,
  source text NOT NULL DEFAULT 'auto',
  status text NOT NULL DEFAULT 'open',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(plan_model, customer_id, warehouse_id, product_id, period_start)
);

CREATE TABLE IF NOT EXISTS coverage_period_cells (
  id text PRIMARY KEY,
  calculation_run_id text NOT NULL REFERENCES calculation_runs(id) ON DELETE CASCADE,
  plan_model text NOT NULL DEFAULT 'iso_week_linear',
  period_key text NOT NULL,
  period_label text NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  lens text NOT NULL,
  row_key text NOT NULL,
  row_label_primary text NOT NULL,
  row_label_secondary text NOT NULL DEFAULT '',
  customer_id text REFERENCES customers(id),
  warehouse_id text REFERENCES warehouses(id),
  product_id text REFERENCES products(id),
  required_qty_ton numeric(12,3) NOT NULL DEFAULT 0,
  allocated_qty_ton numeric(12,3) NOT NULL DEFAULT 0,
  shortage_qty_ton numeric(12,3) NOT NULL DEFAULT 0,
  coverage_percent numeric(8,1) NOT NULL DEFAULT 0,
  open_alert_count integer NOT NULL DEFAULT 0,
  total_alert_count integer NOT NULL DEFAULT 0,
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(calculation_run_id, plan_model, period_key, lens, row_key)
);

CREATE TABLE IF NOT EXISTS operation_logs (
  id text PRIMARY KEY,
  user_id text REFERENCES users(id),
  action_type text NOT NULL,
  object_type text NOT NULL,
  object_id text NOT NULL,
  old_value jsonb,
  new_value jsonb,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS backup_files (
  id text PRIMARY KEY,
  file_name text NOT NULL,
  file_path text NOT NULL,
  file_size_bytes bigint NOT NULL DEFAULT 0,
  checksum text,
  backup_type text NOT NULL,
  status text NOT NULL,
  created_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  message text
);

CREATE TABLE IF NOT EXISTS restore_jobs (
  id text PRIMARY KEY,
  backup_file_id text NOT NULL REFERENCES backup_files(id),
  status text NOT NULL,
  requested_by text REFERENCES users(id),
  pre_restore_backup_file_id text REFERENCES backup_files(id),
  started_at timestamptz,
  completed_at timestamptz,
  message text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS platform_session_reauth_blocks (
  session_fingerprint text PRIMARY KEY,
  platform_account_id text NOT NULL,
  stoka_user_id text NOT NULL REFERENCES users(id),
  restore_job_id text NOT NULL REFERENCES restore_jobs(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_platform_session_reauth_blocks_account
  ON platform_session_reauth_blocks (platform_account_id, created_at);

CREATE INDEX IF NOT EXISTS idx_platform_session_reauth_blocks_user
  ON platform_session_reauth_blocks (stoka_user_id, created_at);

CREATE INDEX IF NOT EXISTS idx_calculation_runs_created_at_desc
  ON calculation_runs (created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS feishu_bitable_settings (
  id text PRIMARY KEY,
  app_id text,
  app_secret text,
  bitable_app_token text,
  plan_table_id text,
  order_table_id text,
  field_mapping_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_probe_at timestamptz,
  last_probe_status text,
  last_probe_error text,
  last_probe_tables_json jsonb,
  last_sync_at timestamptz,
  last_sync_status text,
  last_sync_error text,
  last_sync_summary_json jsonb,
  updated_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS feishu_bitable_sync_runs (
  id text PRIMARY KEY,
  triggered_by text REFERENCES users(id),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status text NOT NULL,
  summary_json jsonb,
  error_message text
);

CREATE INDEX IF NOT EXISTS idx_customer_plans_active_start_window
  ON customer_plans (plan_start_date, plan_end_date, product_id, customer_id, id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_customer_plans_feishu_record_id
  ON customer_plans (feishu_record_id)
  WHERE feishu_record_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_actual_pickups_posted_product_wh_date
  ON actual_pickups (product_id, warehouse_id, outbound_date)
  WHERE status = 'posted';

CREATE INDEX IF NOT EXISTS idx_actual_pickups_feishu_record_id
  ON actual_pickups (feishu_record_id)
  WHERE feishu_record_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_feishu_bitable_sync_runs_started_at
  ON feishu_bitable_sync_runs (started_at);

CREATE INDEX IF NOT EXISTS idx_shipments_active_available_date_product_wh
  ON shipments ((coalesce(expected_warehouse_date, expected_available_date)), product_id, target_warehouse_id)
  WHERE status NOT IN ('cancelled', 'deleted');

CREATE INDEX IF NOT EXISTS idx_shipments_unentered_expected_wh_product
  ON shipments (target_warehouse_id, product_id, expected_warehouse_date, expected_available_date, id)
  WHERE status NOT IN ('cancelled', 'deleted') AND inventory_entered_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_inventories_normal_product_wh
  ON inventories (product_id, warehouse_id)
  WHERE status = 'normal';

CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_import_templates_one_default
  ON inventory_import_templates (is_default)
  WHERE is_default = true;

CREATE INDEX IF NOT EXISTS idx_inventory_import_previews_expires_at
  ON inventory_import_previews (expires_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_inventories_current_wh_product_unique
  ON inventories (warehouse_id, product_id)
  WHERE status = 'normal';

CREATE INDEX IF NOT EXISTS idx_user_customer_scopes_user
  ON user_customer_scopes (user_id, customer_id);

CREATE INDEX IF NOT EXISTS idx_user_permission_overrides_user
  ON user_permission_overrides (user_id, permission_key);

CREATE INDEX IF NOT EXISTS idx_user_preferences_default_customer
  ON user_preferences (default_customer_id);

CREATE INDEX IF NOT EXISTS idx_user_default_managed_customers_user
  ON user_default_managed_customers (user_id, customer_id);

CREATE INDEX IF NOT EXISTS idx_user_responsible_customers_user
  ON user_responsible_customers (user_id, sort_order);

CREATE INDEX IF NOT EXISTS idx_customer_substitutions_customer_product
  ON product_customer_substitutions (customer_id, product_id, substitution_priority);

CREATE INDEX IF NOT EXISTS idx_customer_substitutions_substitute
  ON product_customer_substitutions (customer_id, substitute_product_id);

CREATE TABLE IF NOT EXISTS plan_amplification_publications (
  id integer PRIMARY KEY CHECK (id = 1),
  version integer NOT NULL CHECK (version >= 0),
  revision text NOT NULL,
  published_by text NOT NULL,
  publisher_name text NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  source_key text NOT NULL DEFAULT '',
  settings_json jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE TABLE IF NOT EXISTS plan_amplification_receipts (
  user_id text PRIMARY KEY REFERENCES users(id),
  seen_revision text NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now()
);
`
