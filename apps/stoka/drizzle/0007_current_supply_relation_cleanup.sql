ALTER TABLE "demand_plans" DROP CONSTRAINT IF EXISTS "demand_plans_customer_id_product_id_product_customer_bindings_customer_id_product_id_fk";--> statement-breakpoint
DELETE FROM "product_customer_bindings" WHERE "status" = 'inactive';--> statement-breakpoint
ALTER TABLE "product_customer_bindings" DROP COLUMN IF EXISTS "status";--> statement-breakpoint
ALTER TABLE "customers" DROP COLUMN IF EXISTS "status";
