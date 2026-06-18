DELETE FROM "coverage_period_cells";--> statement-breakpoint
DELETE FROM "warehouse_replenishment_requirements";--> statement-breakpoint
DELETE FROM "allocations";--> statement-breakpoint
DELETE FROM "shortages";--> statement-breakpoint
DELETE FROM "alerts";--> statement-breakpoint
DROP INDEX IF EXISTS "idx_customer_plan_splits_lookup";--> statement-breakpoint
DROP INDEX IF EXISTS "idx_actual_pickups_lookup";--> statement-breakpoint
ALTER TABLE "customer_plan_splits" DROP CONSTRAINT IF EXISTS "customer_plan_splits_customer_id_dc_id_customer_dcs_customer_id_id_fk";--> statement-breakpoint
ALTER TABLE "customer_plan_splits" DROP CONSTRAINT IF EXISTS "customer_plan_splits_dc_id_customer_dcs_id_fk";--> statement-breakpoint
ALTER TABLE "customer_plan_splits" DROP CONSTRAINT IF EXISTS "customer_plan_splits_plan_id_dc_id_unique";--> statement-breakpoint
ALTER TABLE "customer_plan_splits" DROP CONSTRAINT IF EXISTS "customer_plan_splits_plan_id_dc_id_key";--> statement-breakpoint
ALTER TABLE "customer_plan_splits" DROP COLUMN IF EXISTS "dc_id";--> statement-breakpoint
CREATE TABLE "_migration_customer_plan_split_merge" (
  "keep_id" text PRIMARY KEY,
  "plan_id" text NOT NULL,
  "warehouse_id" text NOT NULL,
  "split_qty_ton" numeric(12,3) NOT NULL,
  "split_box_qty" integer NOT NULL,
  "buffered_qty_ton" numeric(12,3) NOT NULL,
  "buffered_box_qty" integer NOT NULL,
  "buffer_extra_qty_ton" numeric(12,3) NOT NULL
);--> statement-breakpoint
INSERT INTO "_migration_customer_plan_split_merge" (
  "keep_id",
  "plan_id",
  "warehouse_id",
  "split_qty_ton",
  "split_box_qty",
  "buffered_qty_ton",
  "buffered_box_qty",
  "buffer_extra_qty_ton"
)
SELECT
  min("id") AS "keep_id",
  "plan_id",
  "warehouse_id",
  sum("split_qty_ton") AS "split_qty_ton",
  sum("split_box_qty")::integer AS "split_box_qty",
  sum("buffered_qty_ton") AS "buffered_qty_ton",
  sum("buffered_box_qty")::integer AS "buffered_box_qty",
  sum("buffer_extra_qty_ton") AS "buffer_extra_qty_ton"
FROM "customer_plan_splits"
GROUP BY "plan_id", "warehouse_id"
HAVING count(*) > 1;--> statement-breakpoint
UPDATE "customer_plan_splits"
SET
  "split_qty_ton" = "_migration_customer_plan_split_merge"."split_qty_ton",
  "split_box_qty" = "_migration_customer_plan_split_merge"."split_box_qty",
  "buffered_qty_ton" = "_migration_customer_plan_split_merge"."buffered_qty_ton",
  "buffered_box_qty" = "_migration_customer_plan_split_merge"."buffered_box_qty",
  "buffer_extra_qty_ton" = "_migration_customer_plan_split_merge"."buffer_extra_qty_ton",
  "updated_at" = now()
FROM "_migration_customer_plan_split_merge"
WHERE "customer_plan_splits"."id" = "_migration_customer_plan_split_merge"."keep_id";--> statement-breakpoint
DELETE FROM "customer_plan_splits"
WHERE "id" IN (
  SELECT victim."id"
  FROM "customer_plan_splits" victim
  JOIN "_migration_customer_plan_split_merge" grouped
    ON grouped."plan_id" = victim."plan_id" AND grouped."warehouse_id" = victim."warehouse_id"
  WHERE victim."id" <> grouped."keep_id"
);--> statement-breakpoint
DROP TABLE "_migration_customer_plan_split_merge";--> statement-breakpoint
ALTER TABLE "customer_plan_splits" ADD CONSTRAINT "customer_plan_splits_plan_id_warehouse_id_unique" UNIQUE ("plan_id", "warehouse_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_customer_plan_splits_lookup"
  ON "customer_plan_splits" ("customer_id", "warehouse_id", "product_id");--> statement-breakpoint
ALTER TABLE "actual_pickups" DROP CONSTRAINT IF EXISTS "actual_pickups_customer_id_dc_id_customer_dcs_customer_id_id_fk";--> statement-breakpoint
ALTER TABLE "actual_pickups" DROP CONSTRAINT IF EXISTS "actual_pickups_dc_id_customer_dcs_id_fk";--> statement-breakpoint
ALTER TABLE "actual_pickups" DROP COLUMN IF EXISTS "dc_id";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_actual_pickups_lookup"
  ON "actual_pickups" ("customer_id", "warehouse_id", "product_id", "outbound_date")
  WHERE "status" = 'posted';--> statement-breakpoint
ALTER TABLE "allocations" DROP CONSTRAINT IF EXISTS "allocations_dc_id_customer_dcs_id_fk";--> statement-breakpoint
ALTER TABLE "allocations" DROP CONSTRAINT IF EXISTS "allocations_target_dc_id_customer_dcs_id_fk";--> statement-breakpoint
ALTER TABLE "allocations" DROP COLUMN IF EXISTS "dc_id";--> statement-breakpoint
ALTER TABLE "allocations" DROP COLUMN IF EXISTS "target_dc_id";--> statement-breakpoint
ALTER TABLE "shortages" DROP CONSTRAINT IF EXISTS "shortages_dc_id_customer_dcs_id_fk";--> statement-breakpoint
ALTER TABLE "shortages" DROP COLUMN IF EXISTS "dc_id";--> statement-breakpoint
ALTER TABLE "shortages" ADD COLUMN IF NOT EXISTS "warehouse_id" text REFERENCES "warehouses"("id");--> statement-breakpoint
UPDATE "shortages" SET "warehouse_id" = "affected_warehouse_id" WHERE "warehouse_id" IS NULL;--> statement-breakpoint
ALTER TABLE "shortages" ALTER COLUMN "warehouse_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "alerts" DROP CONSTRAINT IF EXISTS "alerts_dc_id_customer_dcs_id_fk";--> statement-breakpoint
ALTER TABLE "alerts" DROP COLUMN IF EXISTS "dc_id";--> statement-breakpoint
ALTER TABLE "alerts" ADD COLUMN IF NOT EXISTS "warehouse_id" text REFERENCES "warehouses"("id");--> statement-breakpoint
ALTER TABLE "warehouse_replenishment_requirements" DROP CONSTRAINT IF EXISTS "warehouse_replenishment_requirements_customer_id_dc_id_customer_dcs_customer_id_id_fk";--> statement-breakpoint
ALTER TABLE "warehouse_replenishment_requirements" DROP CONSTRAINT IF EXISTS "warehouse_replenishment_requirements_dc_id_customer_dcs_id_fk";--> statement-breakpoint
ALTER TABLE "warehouse_replenishment_requirements" DROP CONSTRAINT IF EXISTS "warehouse_replenishment_requirements_customer_id_dc_id_warehouse_id_product_id_period_start_unique";--> statement-breakpoint
ALTER TABLE "warehouse_replenishment_requirements" DROP CONSTRAINT IF EXISTS "warehouse_replenishment_requirements_customer_id_dc_id_warehouse_id_product_id_period_start_key";--> statement-breakpoint
ALTER TABLE "warehouse_replenishment_requirements" DROP COLUMN IF EXISTS "dc_id";--> statement-breakpoint
ALTER TABLE "warehouse_replenishment_requirements" ADD CONSTRAINT "warehouse_replenishment_requirements_customer_id_warehouse_id_product_id_period_start_unique"
  UNIQUE ("customer_id", "warehouse_id", "product_id", "period_start");--> statement-breakpoint
ALTER TABLE "coverage_period_cells" DROP CONSTRAINT IF EXISTS "coverage_period_cells_dc_id_customer_dcs_id_fk";--> statement-breakpoint
ALTER TABLE "coverage_period_cells" DROP COLUMN IF EXISTS "dc_id";--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "customer_plan_split_templates" (
  "id" text PRIMARY KEY,
  "customer_id" text NOT NULL REFERENCES "customers"("id"),
  "template_name" text NOT NULL,
  "season_label" text,
  "status" text NOT NULL DEFAULT 'active',
  "created_by" text REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "customer_plan_split_template_lines" (
  "id" text PRIMARY KEY,
  "template_id" text NOT NULL REFERENCES "customer_plan_split_templates"("id") ON DELETE CASCADE,
  "customer_id" text NOT NULL REFERENCES "customers"("id"),
  "warehouse_id" text NOT NULL REFERENCES "warehouses"("id"),
  "split_ratio_pct" numeric(6,2) NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("template_id", "warehouse_id")
);--> statement-breakpoint
DROP TABLE IF EXISTS "customer_dc_warehouse_routes" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "customer_dcs" CASCADE;
