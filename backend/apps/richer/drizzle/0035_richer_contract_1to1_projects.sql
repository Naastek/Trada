ALTER TABLE "trade_deals" ADD COLUMN IF NOT EXISTS "name" text;
--> statement-breakpoint
ALTER TABLE "trade_deals" ALTER COLUMN "category_id" DROP NOT NULL;
--> statement-breakpoint
DROP INDEX IF EXISTS "uq_legal_contracts_identity";
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM "legal_contracts"
    WHERE "folio_contract_id" IS NOT NULL
    GROUP BY "folio_contract_id"
    HAVING COUNT(*) > 1
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS "uq_legal_contracts_folio_contract_id"
      ON "legal_contracts" USING btree ("folio_contract_id")
      WHERE "folio_contract_id" IS NOT NULL;
  END IF;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "contract_lines" (
  "id" text PRIMARY KEY NOT NULL,
  "contract_id" text NOT NULL REFERENCES "legal_contracts"("id") ON DELETE CASCADE,
  "product_id" text NOT NULL REFERENCES "products"("id"),
  "quantity" numeric(18, 3),
  "quantity_unit" text,
  "unit_weight_kg" numeric(18, 4),
  "pricing_mode" text NOT NULL DEFAULT 'unit_price',
  "unit_price" numeric(18, 6),
  "total_amount" numeric(18, 2),
  "valid_from" date,
  "valid_to" date,
  "source_file_id" text,
  "change_reason" text NOT NULL DEFAULT '',
  "sort_order" integer NOT NULL DEFAULT 0,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "chk_contract_lines_pricing_mode" CHECK ("pricing_mode" in ('unit_price', 'total_amount')),
  CONSTRAINT "chk_contract_lines_quantity" CHECK ("quantity" is null or "quantity" > 0),
  CONSTRAINT "chk_contract_lines_unit_weight" CHECK ("unit_weight_kg" is null or "unit_weight_kg" > 0),
  CONSTRAINT "chk_contract_lines_unit_price" CHECK ("unit_price" is null or "unit_price" >= 0),
  CONSTRAINT "chk_contract_lines_total_amount" CHECK ("total_amount" is null or "total_amount" >= 0),
  CONSTRAINT "chk_contract_lines_dates" CHECK ("valid_from" is null or "valid_to" is null or "valid_to" >= "valid_from")
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = '"contract_lines"'::regclass AND contype = 'f'
      AND confrelid = '"products"'::regclass
  ) THEN
    ALTER TABLE "contract_lines"
      ADD CONSTRAINT "fk_contract_lines_product"
      FOREIGN KEY ("product_id") REFERENCES "products"("id");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"contract_lines"'::regclass AND conname = 'chk_contract_lines_pricing_mode') THEN
    ALTER TABLE "contract_lines" ADD CONSTRAINT "chk_contract_lines_pricing_mode" CHECK ("pricing_mode" in ('unit_price', 'total_amount'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"contract_lines"'::regclass AND conname = 'chk_contract_lines_quantity') THEN
    ALTER TABLE "contract_lines" ADD CONSTRAINT "chk_contract_lines_quantity" CHECK ("quantity" is null or "quantity" > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"contract_lines"'::regclass AND conname = 'chk_contract_lines_unit_weight') THEN
    ALTER TABLE "contract_lines" ADD CONSTRAINT "chk_contract_lines_unit_weight" CHECK ("unit_weight_kg" is null or "unit_weight_kg" > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"contract_lines"'::regclass AND conname = 'chk_contract_lines_unit_price') THEN
    ALTER TABLE "contract_lines" ADD CONSTRAINT "chk_contract_lines_unit_price" CHECK ("unit_price" is null or "unit_price" >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"contract_lines"'::regclass AND conname = 'chk_contract_lines_total_amount') THEN
    ALTER TABLE "contract_lines" ADD CONSTRAINT "chk_contract_lines_total_amount" CHECK ("total_amount" is null or "total_amount" >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"contract_lines"'::regclass AND conname = 'chk_contract_lines_dates') THEN
    ALTER TABLE "contract_lines" ADD CONSTRAINT "chk_contract_lines_dates" CHECK ("valid_from" is null or "valid_to" is null or "valid_to" >= "valid_from");
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_contract_lines_contract" ON "contract_lines" USING btree ("contract_id", "sort_order");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_contract_lines_product" ON "contract_lines" USING btree ("product_id");
--> statement-breakpoint
ALTER TABLE "other_cost_items" ADD COLUMN IF NOT EXISTS "deal_id" text REFERENCES "trade_deals"("id");
--> statement-breakpoint
ALTER TABLE "other_cost_items" ALTER COLUMN "contract_link_id" DROP NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_other_cost_items_deal" ON "other_cost_items" USING btree ("deal_id");
