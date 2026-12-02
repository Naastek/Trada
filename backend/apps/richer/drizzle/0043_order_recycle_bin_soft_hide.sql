ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "deleted_reason" text;
--> statement-breakpoint
ALTER TABLE "freight_orders" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "freight_orders" ADD COLUMN IF NOT EXISTS "deleted_reason" text;
--> statement-breakpoint
ALTER TABLE "contract_amount_items" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "contract_amount_items" ADD COLUMN IF NOT EXISTS "deleted_reason" text;
