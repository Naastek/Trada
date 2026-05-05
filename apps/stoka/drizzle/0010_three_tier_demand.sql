ALTER TABLE "demand_plans" ADD COLUMN IF NOT EXISTS "demand_tier" text;--> statement-breakpoint
ALTER TABLE "demand_plans" ADD COLUMN IF NOT EXISTS "granularity" text NOT NULL DEFAULT 'day';--> statement-breakpoint
ALTER TABLE "demand_plans" ADD COLUMN IF NOT EXISTS "supersedes_demand_id" text;--> statement-breakpoint
UPDATE "demand_plans"
SET "demand_tier" = CASE
  WHEN "demand_type" = 'estimated' THEN 'rough_midterm'
  WHEN "demand_type" = 'precise' THEN 'detailed_nearterm'
  ELSE "demand_type"
END
WHERE "demand_tier" IS NULL;--> statement-breakpoint
ALTER TABLE "demand_plans" ALTER COLUMN "demand_tier" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "demand_plans" ALTER COLUMN "demand_tier" SET DEFAULT 'detailed_nearterm';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_demand_plans_effective"
  ON "demand_plans" ("customer_id", "dc_id", "product_id", "demand_start_date", "demand_end_date")
  WHERE "status" = 'confirmed';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_demand_plans_supersedes"
  ON "demand_plans" ("supersedes_demand_id")
  WHERE "supersedes_demand_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inventory_snapshots" (
  "id" text PRIMARY KEY,
  "warehouse_id" text NOT NULL REFERENCES "warehouses"("id"),
  "product_id" text NOT NULL REFERENCES "products"("id"),
  "on_hand_qty_ton" numeric(12,3) NOT NULL,
  "allocated_qty_ton" numeric(12,3) NOT NULL,
  "frozen_qty_ton" numeric(12,3) NOT NULL,
  "safety_stock_qty_ton" numeric(12,3) NOT NULL,
  "snapshot_at" timestamptz NOT NULL DEFAULT now(),
  "source" text NOT NULL,
  UNIQUE ("warehouse_id", "product_id", "snapshot_at")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_inventory_snapshots_lookup"
  ON "inventory_snapshots" ("warehouse_id", "product_id", "snapshot_at" DESC);--> statement-breakpoint
INSERT INTO "inventory_snapshots"
  ("id", "warehouse_id", "product_id", "on_hand_qty_ton", "allocated_qty_ton", "frozen_qty_ton", "safety_stock_qty_ton", "snapshot_at", "source")
SELECT 'IS-' || "id", "warehouse_id", "product_id", "on_hand_qty_ton", "allocated_qty_ton", "frozen_qty_ton", "safety_stock_qty_ton", "update_time", "update_source"
FROM "inventories"
ON CONFLICT DO NOTHING;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "dc_warehouse_quotas" (
  "id" text PRIMARY KEY,
  "calculation_run_id" text REFERENCES "calculation_runs"("id"),
  "demand_id" text REFERENCES "demand_plans"("id"),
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
CREATE OR REPLACE VIEW "effective_demand" AS
WITH RECURSIVE day_grid(
  "customer_id",
  "dc_id",
  "product_id",
  "demand_date",
  "demand_end_date",
  "demand_tier",
  "quantity_ton",
  "source_demand_id",
  "updated_at"
) AS (
  SELECT
    "customer_id",
    "dc_id",
    "product_id",
    "demand_start_date" AS "demand_date",
    "demand_end_date",
    "demand_tier",
    ("quantity_ton" / greatest(("demand_end_date" - "demand_start_date" + 1), 1))::numeric(12,3) AS "quantity_ton",
    "id" AS "source_demand_id",
    "updated_at"
  FROM "demand_plans"
  WHERE "status" = 'confirmed'
  UNION ALL
  SELECT
    "customer_id",
    "dc_id",
    "product_id",
    ("demand_date" + 1)::date AS "demand_date",
    "demand_end_date",
    "demand_tier",
    "quantity_ton",
    "source_demand_id",
    "updated_at"
  FROM day_grid
  WHERE "demand_date" < "demand_end_date"
)
SELECT DISTINCT ON ("customer_id", "dc_id", "product_id", "demand_date")
  "customer_id",
  "dc_id",
  "product_id",
  "demand_date",
  "quantity_ton",
  "demand_tier" AS "source_tier",
  "source_demand_id"
FROM day_grid
ORDER BY
  "customer_id",
  "dc_id",
  "product_id",
  "demand_date",
  CASE "demand_tier"
    WHEN 'actual_pickup' THEN 1
    WHEN 'detailed_nearterm' THEN 2
    WHEN 'rough_midterm' THEN 3
    ELSE 99
  END,
  "updated_at" DESC;
