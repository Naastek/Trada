ALTER TABLE "demand_plans" ADD COLUMN IF NOT EXISTS "demand_start_date" date;--> statement-breakpoint
ALTER TABLE "demand_plans" ADD COLUMN IF NOT EXISTS "demand_end_date" date;--> statement-breakpoint
UPDATE "demand_plans"
SET "demand_start_date" = "demand_date"
WHERE "demand_start_date" IS NULL;--> statement-breakpoint
UPDATE "demand_plans"
SET "demand_end_date" = "demand_date"
WHERE "demand_end_date" IS NULL;--> statement-breakpoint
ALTER TABLE "demand_plans" ALTER COLUMN "demand_start_date" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "demand_plans" ALTER COLUMN "demand_end_date" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "production_days" integer NOT NULL DEFAULT 15;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "ocean_days" integer NOT NULL DEFAULT 30;--> statement-breakpoint
DELETE FROM "parameters"
WHERE "key" IN ('planning_horizon_days', 'safety_stock_days', 'shipment_delay_alert_days');--> statement-breakpoint
UPDATE "parameters"
SET "label" = '默认安全库存比例',
    "value_json" = CASE WHEN "value_json" = '0.1'::jsonb THEN '10'::jsonb ELSE "value_json" END,
    "category" = 'inventory',
    "updated_at" = now()
WHERE "key" = 'safety_stock_ratio';
