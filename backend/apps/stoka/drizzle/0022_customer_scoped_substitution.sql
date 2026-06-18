ALTER TABLE "product_customer_bindings"
  ADD COLUMN IF NOT EXISTS "is_substitutable" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "product_customer_bindings"
  ADD COLUMN IF NOT EXISTS "substitution_priority" integer NOT NULL DEFAULT 1;
--> statement-breakpoint
UPDATE "product_customer_bindings"
SET "is_substitutable" = products."is_substitutable",
    "updated_at" = now()
FROM "products"
WHERE products."id" = "product_customer_bindings"."product_id"
  AND products."is_substitutable" = true;
