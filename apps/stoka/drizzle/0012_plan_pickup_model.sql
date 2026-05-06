CREATE TABLE IF NOT EXISTS "customer_plans" (
  "id" text PRIMARY KEY,
  "customer_id" text NOT NULL REFERENCES "customers"("id"),
  "product_id" text NOT NULL REFERENCES "products"("id"),
  "plan_start_date" date NOT NULL,
  "plan_end_date" date NOT NULL,
  "total_qty_ton" numeric(12,3) NOT NULL,
  "total_box_qty" integer NOT NULL,
  "planning_buffer_pct" numeric(6,2) NOT NULL DEFAULT 120,
  "total_buffered_qty_ton" numeric(12,3) NOT NULL,
  "total_buffer_extra_qty_ton" numeric(12,3) NOT NULL,
  "source" text NOT NULL DEFAULT 'manual',
  "status" text NOT NULL DEFAULT 'active',
  "created_by" text REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "customer_plan_splits" (
  "id" text PRIMARY KEY,
  "plan_id" text NOT NULL REFERENCES "customer_plans"("id") ON DELETE CASCADE,
  "customer_id" text NOT NULL REFERENCES "customers"("id"),
  "dc_id" text NOT NULL REFERENCES "customer_dcs"("id"),
  "warehouse_id" text NOT NULL REFERENCES "warehouses"("id"),
  "product_id" text NOT NULL REFERENCES "products"("id"),
  "split_qty_ton" numeric(12,3) NOT NULL,
  "split_box_qty" integer NOT NULL,
  "buffered_qty_ton" numeric(12,3) NOT NULL,
  "buffered_box_qty" integer NOT NULL,
  "buffer_extra_qty_ton" numeric(12,3) NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("plan_id", "dc_id"),
  FOREIGN KEY ("customer_id", "dc_id") REFERENCES "customer_dcs"("customer_id", "id")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "actual_pickups" (
  "id" text PRIMARY KEY,
  "customer_id" text NOT NULL REFERENCES "customers"("id"),
  "dc_id" text NOT NULL REFERENCES "customer_dcs"("id"),
  "warehouse_id" text NOT NULL REFERENCES "warehouses"("id"),
  "product_id" text NOT NULL REFERENCES "products"("id"),
  "outbound_date" date NOT NULL,
  "qty_ton" numeric(12,3) NOT NULL,
  "box_qty" integer NOT NULL,
  "status" text NOT NULL DEFAULT 'posted',
  "source" text NOT NULL DEFAULT 'manual',
  "created_by" text REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "cancelled_by" text REFERENCES "users"("id"),
  "cancelled_at" timestamptz,
  "remark" text,
  FOREIGN KEY ("customer_id", "dc_id") REFERENCES "customer_dcs"("customer_id", "id")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "business_calendar_days" (
  "date" date PRIMARY KEY,
  "kind" text NOT NULL,
  "name" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "ciq_days" integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "expected_arrival_date" date;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "expected_customs_complete_date" date;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "expected_ciq_certification_date" date;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "expected_warehouse_date" date;--> statement-breakpoint
UPDATE "shipments"
SET "ciq_days" = "inspection_delay_days"
WHERE "ciq_days" = 0 AND "inspection_delay_days" <> 0;--> statement-breakpoint
UPDATE "shipments"
SET "expected_arrival_date" = COALESCE("eta", "expected_available_date"),
    "expected_customs_complete_date" = "expected_available_date",
    "expected_ciq_certification_date" = "expected_available_date",
    "expected_warehouse_date" = "expected_available_date"
WHERE "expected_warehouse_date" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_customer_plans_lookup"
  ON "customer_plans" ("customer_id", "product_id", "plan_start_date", "plan_end_date")
  WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_customer_plan_splits_lookup"
  ON "customer_plan_splits" ("customer_id", "dc_id", "warehouse_id", "product_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_actual_pickups_lookup"
  ON "actual_pickups" ("customer_id", "dc_id", "warehouse_id", "product_id", "outbound_date")
  WHERE "status" = 'posted';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_shipments_expected_warehouse"
  ON "shipments" ("target_warehouse_id", "product_id", "expected_warehouse_date")
  WHERE "status" NOT IN ('cancelled', 'deleted');--> statement-breakpoint
ALTER TABLE "allocations" DROP CONSTRAINT IF EXISTS "allocations_demand_id_demand_plans_id_fk";--> statement-breakpoint
ALTER TABLE "shortages" DROP CONSTRAINT IF EXISTS "shortages_demand_id_demand_plans_id_fk";--> statement-breakpoint
ALTER TABLE "dc_warehouse_quotas" DROP CONSTRAINT IF EXISTS "dc_warehouse_quotas_demand_id_demand_plans_id_fk";--> statement-breakpoint
DELETE FROM "plan_snapshots";--> statement-breakpoint
DELETE FROM "alerts";--> statement-breakpoint
DELETE FROM "dc_warehouse_quotas";--> statement-breakpoint
DELETE FROM "shortages";--> statement-breakpoint
DELETE FROM "allocations";--> statement-breakpoint
DELETE FROM "outbound_logs";--> statement-breakpoint
DELETE FROM "demand_plans";--> statement-breakpoint
DELETE FROM "calculation_runs";--> statement-breakpoint
DELETE FROM "customer_dc_warehouse_routes" WHERE "route_role" = 'backup';--> statement-breakpoint
INSERT INTO "parameters" ("key", "value_json", "label", "category")
VALUES
  ('planning_buffer_pct', '120'::jsonb, '计划安全库存放大比例', 'inventory'),
  ('ciq_days', '0'::jsonb, 'CIQ 发证周期', 'time'),
  ('use_business_days_for_clearance', 'true'::jsonb, '清关和 CIQ 使用工作日', 'time')
ON CONFLICT ("key") DO NOTHING;
