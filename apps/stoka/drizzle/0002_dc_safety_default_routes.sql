ALTER TABLE "customer_dcs" ADD COLUMN IF NOT EXISTS "safety_stock_ratio" numeric(5,2) NOT NULL DEFAULT 0;--> statement-breakpoint
UPDATE "customer_dc_warehouse_routes"
SET "status" = 'inactive', "updated_at" = now()
WHERE "route_role" = 'backup' AND "status" = 'active';
