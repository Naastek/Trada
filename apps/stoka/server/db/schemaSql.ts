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
  box_weight_kg numeric(12,3) NOT NULL DEFAULT 10,
  base_unit text NOT NULL DEFAULT 'ton',
  box_conversion_rate numeric(12,3) NOT NULL,
  is_substitutable boolean NOT NULL DEFAULT false,
  shelf_life_days integer,
  min_production_qty numeric(12,3),
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS customers (
  id text PRIMARY KEY,
  customer_code text NOT NULL UNIQUE,
  customer_name text NOT NULL,
  demand_mode text NOT NULL DEFAULT 'estimated_precise',
  default_forecast_method text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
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

CREATE TABLE IF NOT EXISTS customer_dcs (
  id text PRIMARY KEY,
  customer_id text NOT NULL REFERENCES customers(id),
  dc_code text NOT NULL,
  dc_name text NOT NULL,
  region text NOT NULL,
  safety_stock_ratio numeric(5,2) NOT NULL DEFAULT 0,
  demand_split_ratio numeric(5,2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(customer_id, dc_code),
  UNIQUE(customer_id, id)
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

CREATE TABLE IF NOT EXISTS customer_dc_warehouse_routes (
  id text PRIMARY KEY,
  customer_id text NOT NULL REFERENCES customers(id),
  dc_id text NOT NULL REFERENCES customer_dcs(id),
  warehouse_id text NOT NULL REFERENCES warehouses(id),
  route_role text NOT NULL,
  priority integer NOT NULL DEFAULT 1,
  transport_days integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(customer_id, dc_id, warehouse_id),
  FOREIGN KEY (customer_id, dc_id) REFERENCES customer_dcs(customer_id, id)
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
  total_buffered_qty_ton numeric(12,3) NOT NULL,
  total_buffer_extra_qty_ton numeric(12,3) NOT NULL,
  source text NOT NULL DEFAULT 'manual',
  status text NOT NULL DEFAULT 'active',
  created_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS customer_plan_splits (
  id text PRIMARY KEY,
  plan_id text NOT NULL REFERENCES customer_plans(id) ON DELETE CASCADE,
  customer_id text NOT NULL REFERENCES customers(id),
  dc_id text NOT NULL REFERENCES customer_dcs(id),
  warehouse_id text NOT NULL REFERENCES warehouses(id),
  product_id text NOT NULL REFERENCES products(id),
  split_qty_ton numeric(12,3) NOT NULL,
  split_box_qty integer NOT NULL,
  buffered_qty_ton numeric(12,3) NOT NULL,
  buffered_box_qty integer NOT NULL,
  buffer_extra_qty_ton numeric(12,3) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(plan_id, dc_id),
  FOREIGN KEY (customer_id, dc_id) REFERENCES customer_dcs(customer_id, id)
);

CREATE TABLE IF NOT EXISTS actual_pickups (
  id text PRIMARY KEY,
  customer_id text NOT NULL REFERENCES customers(id),
  dc_id text NOT NULL REFERENCES customer_dcs(id),
  warehouse_id text NOT NULL REFERENCES warehouses(id),
  product_id text NOT NULL REFERENCES products(id),
  outbound_date date NOT NULL,
  qty_ton numeric(12,3) NOT NULL,
  box_qty integer NOT NULL,
  status text NOT NULL DEFAULT 'posted',
  source text NOT NULL DEFAULT 'manual',
  created_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  cancelled_by text REFERENCES users(id),
  cancelled_at timestamptz,
  remark text,
  FOREIGN KEY (customer_id, dc_id) REFERENCES customer_dcs(customer_id, id)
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

CREATE TABLE IF NOT EXISTS demand_plans (
  id text PRIMARY KEY,
  customer_id text NOT NULL REFERENCES customers(id),
  dc_id text NOT NULL REFERENCES customer_dcs(id),
  product_id text NOT NULL REFERENCES products(id),
  demand_type text NOT NULL,
  demand_tier text NOT NULL DEFAULT 'detailed_nearterm',
  granularity text NOT NULL DEFAULT 'day',
  supersedes_demand_id text,
  demand_date date NOT NULL,
  demand_start_date date NOT NULL,
  demand_end_date date NOT NULL,
  demand_period text NOT NULL DEFAULT 'day',
  quantity_ton numeric(12,3) NOT NULL,
  confidence_level numeric(5,2),
  source text NOT NULL DEFAULT 'manual',
  version text NOT NULL DEFAULT 'v1',
  status text NOT NULL DEFAULT 'confirmed',
  reason text,
  created_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (customer_id, dc_id) REFERENCES customer_dcs(customer_id, id)
);

CREATE TABLE IF NOT EXISTS historical_sales (
  id text PRIMARY KEY,
  customer_id text NOT NULL REFERENCES customers(id),
  dc_id text NOT NULL REFERENCES customer_dcs(id),
  product_id text NOT NULL REFERENCES products(id),
  period_start date NOT NULL,
  period_end date NOT NULL,
  quantity_ton numeric(12,3) NOT NULL,
  source_year integer NOT NULL,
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
  update_source text NOT NULL DEFAULT 'manual',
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
  snapshot_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL,
  UNIQUE(warehouse_id, product_id, snapshot_at)
);

CREATE TABLE IF NOT EXISTS outbound_logs (
  id text PRIMARY KEY,
  customer_id text NOT NULL REFERENCES customers(id),
  dc_id text NOT NULL REFERENCES customer_dcs(id),
  warehouse_id text NOT NULL REFERENCES warehouses(id),
  product_id text NOT NULL REFERENCES products(id),
  inventory_id text NOT NULL REFERENCES inventories(id),
  demand_id text NOT NULL REFERENCES demand_plans(id),
  quantity_ton numeric(12,3) NOT NULL,
  pickup_date date NOT NULL,
  status text NOT NULL DEFAULT 'posted',
  created_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  undone_by text REFERENCES users(id),
  undone_at timestamptz,
  remark text,
  FOREIGN KEY (customer_id, dc_id) REFERENCES customer_dcs(customer_id, id)
);

CREATE TABLE IF NOT EXISTS shipments (
  id text PRIMARY KEY,
  shipment_code text NOT NULL UNIQUE,
  vessel_code text NOT NULL DEFAULT '未设置',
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
  production_days integer NOT NULL DEFAULT 15,
  ocean_days integer NOT NULL DEFAULT 30,
  customs_days integer NOT NULL DEFAULT 7,
  inspection_delay_days integer NOT NULL DEFAULT 0,
  ciq_days integer NOT NULL DEFAULT 0,
  port_to_warehouse_days integer NOT NULL DEFAULT 3,
  expected_arrival_date date,
  expected_customs_complete_date date,
  expected_ciq_certification_date date,
  expected_warehouse_date date,
  expected_available_date date NOT NULL,
  status text NOT NULL DEFAULT 'planned',
  remark text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS calculation_runs (
  id text PRIMARY KEY,
  triggered_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS plan_snapshots (
  id text PRIMARY KEY,
  calculation_run_id text NOT NULL REFERENCES calculation_runs(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  summary_json jsonb NOT NULL,
  pinned boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS allocations (
  id text PRIMARY KEY,
  calculation_run_id text NOT NULL REFERENCES calculation_runs(id),
  demand_id text NOT NULL,
  customer_id text NOT NULL REFERENCES customers(id),
  dc_id text NOT NULL REFERENCES customer_dcs(id),
  product_id text NOT NULL REFERENCES products(id),
  source_type text NOT NULL,
  source_id text NOT NULL,
  source_warehouse_id text NOT NULL REFERENCES warehouses(id),
  target_dc_id text NOT NULL REFERENCES customer_dcs(id),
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
  demand_id text NOT NULL,
  customer_id text NOT NULL REFERENCES customers(id),
  dc_id text NOT NULL REFERENCES customer_dcs(id),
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
  alert_type text NOT NULL,
  risk_level text NOT NULL,
  customer_id text REFERENCES customers(id),
  dc_id text REFERENCES customer_dcs(id),
  product_id text REFERENCES products(id),
  affected_qty_ton numeric(12,3),
  affected_date date,
  reason text NOT NULL,
  suggested_action text NOT NULL,
  owner text,
  status text NOT NULL DEFAULT 'open',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dc_warehouse_quotas (
  id text PRIMARY KEY,
  calculation_run_id text REFERENCES calculation_runs(id),
  demand_id text,
  customer_id text NOT NULL REFERENCES customers(id),
  dc_id text NOT NULL REFERENCES customer_dcs(id),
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
  UNIQUE(customer_id, dc_id, warehouse_id, product_id, period_start),
  FOREIGN KEY (customer_id, dc_id) REFERENCES customer_dcs(customer_id, id)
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
`
