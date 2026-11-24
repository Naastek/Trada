ALTER TABLE "legal_contracts" ADD COLUMN IF NOT EXISTS "folio_contract_id" text;
--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN IF NOT EXISTS "folio_code" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_legal_contracts_folio_contract" ON "legal_contracts" USING btree ("folio_contract_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "richer_product_configs" (
  "product_id" text PRIMARY KEY NOT NULL,
  "category_id" text NOT NULL REFERENCES "categories"("id"),
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
