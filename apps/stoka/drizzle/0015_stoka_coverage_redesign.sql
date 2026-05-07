CREATE TABLE IF NOT EXISTS "warehouse_replenishment_requirements" (
  "id" text PRIMARY KEY,
  "calculation_run_id" text REFERENCES "calculation_runs"("id"),
  "demand_id" text,
  "customer_id" text NOT NULL REFERENCES "customers"("id"),
  "dc_id" text NOT NULL REFERENCES "customer_dcs"("id"),
  "warehouse_id" text NOT NULL REFERENCES "warehouses"("id"),
  "product_id" text NOT NULL REFERENCES "products"("id"),
  "period_start" date NOT NULL,
  "period_end" date NOT NULL,
  "required_qty_ton" numeric(12,3) NOT NULL,
  "reserved_qty_ton" numeric(12,3) NOT NULL DEFAULT 0,
  "shortage_qty_ton" numeric(12,3) NOT NULL DEFAULT 0,
  "source" text NOT NULL DEFAULT 'auto',
  "status" text NOT NULL DEFAULT 'open',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("customer_id", "dc_id", "warehouse_id", "product_id", "period_start"),
  FOREIGN KEY ("customer_id", "dc_id") REFERENCES "customer_dcs"("customer_id", "id")
);--> statement-breakpoint
INSERT INTO "warehouse_replenishment_requirements"
  (id, calculation_run_id, demand_id, customer_id, dc_id, warehouse_id, product_id,
   period_start, period_end, required_qty_ton, reserved_qty_ton, shortage_qty_ton, source, status,
   created_at, updated_at)
SELECT id, calculation_run_id, demand_id, customer_id, dc_id, warehouse_id, product_id,
       period_start, period_end, required_qty_ton, reserved_qty_ton, shortage_qty_ton, source, status,
       created_at, updated_at
FROM "dc_warehouse_quotas"
ON CONFLICT ("customer_id", "dc_id", "warehouse_id", "product_id", "period_start") DO NOTHING;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "coverage_period_cells" (
  "id" text PRIMARY KEY,
  "calculation_run_id" text NOT NULL REFERENCES "calculation_runs"("id") ON DELETE CASCADE,
  "period_key" text NOT NULL,
  "period_label" text NOT NULL,
  "period_start" date NOT NULL,
  "period_end" date NOT NULL,
  "lens" text NOT NULL,
  "row_key" text NOT NULL,
  "row_label_primary" text NOT NULL,
  "row_label_secondary" text NOT NULL DEFAULT '',
  "customer_id" text REFERENCES "customers"("id"),
  "dc_id" text REFERENCES "customer_dcs"("id"),
  "warehouse_id" text REFERENCES "warehouses"("id"),
  "product_id" text REFERENCES "products"("id"),
  "required_qty_ton" numeric(12,3) NOT NULL DEFAULT 0,
  "allocated_qty_ton" numeric(12,3) NOT NULL DEFAULT 0,
  "shortage_qty_ton" numeric(12,3) NOT NULL DEFAULT 0,
  "coverage_percent" numeric(8,1) NOT NULL DEFAULT 0,
  "open_alert_count" integer NOT NULL DEFAULT 0,
  "total_alert_count" integer NOT NULL DEFAULT 0,
  "status" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("calculation_run_id", "period_key", "lens", "row_key")
);--> statement-breakpoint
ALTER TABLE "calculation_runs" ADD COLUMN IF NOT EXISTS "pinned" boolean NOT NULL DEFAULT false;--> statement-breakpoint
ALTER TABLE "calculation_runs" ADD COLUMN IF NOT EXISTS "summary_json" jsonb NOT NULL DEFAULT '{}'::jsonb;--> statement-breakpoint
DROP TABLE IF EXISTS "plan_snapshots" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "dc_warehouse_quotas" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "outbound_logs" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "historical_sales" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "demand_plans" CASCADE;--> statement-breakpoint
ALTER TABLE "shipments" DROP COLUMN IF EXISTS "inspection_delay_days";--> statement-breakpoint
DELETE FROM "parameters" WHERE "key" IN ('inspection_delay_days', 'quota_period_granularity', 'snapshot_retention_days');
