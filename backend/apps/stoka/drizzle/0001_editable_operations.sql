ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "specification" text NOT NULL DEFAULT '10kg/箱';--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "box_weight_kg" numeric(12,3) NOT NULL DEFAULT 10;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "vessel_code" text NOT NULL DEFAULT '未设置';
