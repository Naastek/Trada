ALTER TABLE "feishu_inventory_settings" ADD COLUMN "app_id" text;--> statement-breakpoint
ALTER TABLE "feishu_inventory_settings" ADD COLUMN "app_secret" text;--> statement-breakpoint
INSERT INTO "feishu_inventory_settings" ("id", "app_id", "app_secret", "source_url", "revision")
SELECT 'default', "app_id", "app_secret", '', 'migrated-from-bitable'
FROM "feishu_bitable_settings"
WHERE "id" = 'default'
  AND ("app_id" IS NOT NULL OR "app_secret" IS NOT NULL)
ON CONFLICT ("id") DO UPDATE
SET "app_id" = COALESCE("feishu_inventory_settings"."app_id", EXCLUDED."app_id"),
    "app_secret" = COALESCE("feishu_inventory_settings"."app_secret", EXCLUDED."app_secret");--> statement-breakpoint
DELETE FROM "allocations";--> statement-breakpoint
DELETE FROM "shortages";--> statement-breakpoint
DELETE FROM "alerts";--> statement-breakpoint
DELETE FROM "warehouse_replenishment_requirements";--> statement-breakpoint
DELETE FROM "coverage_period_cells";--> statement-breakpoint
DELETE FROM "calculation_runs";--> statement-breakpoint
DELETE FROM "plan_analysis_month_baselines";--> statement-breakpoint
DELETE FROM "plan_amplification_publications";--> statement-breakpoint
DELETE FROM "plan_amplification_receipts";--> statement-breakpoint
DELETE FROM "customer_plan_splits";--> statement-breakpoint
DELETE FROM "customer_plans";--> statement-breakpoint
DELETE FROM "actual_pickups";--> statement-breakpoint
DELETE FROM "folio_business_snapshots" WHERE "source_table" IN ('customer_plans', 'actual_pickups');--> statement-breakpoint
DROP TABLE IF EXISTS "feishu_bitable_sync_runs";--> statement-breakpoint
DROP TABLE IF EXISTS "feishu_bitable_settings";--> statement-breakpoint
DROP INDEX IF EXISTS "idx_actual_pickups_feishu_record_id";--> statement-breakpoint
DROP INDEX IF EXISTS "idx_customer_plans_feishu_record_id";--> statement-breakpoint
ALTER TABLE "actual_pickups" DROP COLUMN IF EXISTS "feishu_record_id";--> statement-breakpoint
ALTER TABLE "customer_plans" DROP COLUMN IF EXISTS "feishu_record_id";
