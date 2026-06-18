ALTER TABLE "products" DROP COLUMN IF EXISTS "is_substitutable";--> statement-breakpoint
ALTER TABLE "product_customer_bindings" DROP COLUMN IF EXISTS "is_substitutable";--> statement-breakpoint
ALTER TABLE "product_customer_bindings" DROP COLUMN IF EXISTS "substitution_priority";
