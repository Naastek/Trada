ALTER TABLE "legal_contracts" ALTER COLUMN "party_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN IF NOT EXISTS "folio_contract_kind" text;
--> statement-breakpoint
ALTER TABLE "legal_contracts" DROP CONSTRAINT IF EXISTS "chk_legal_contracts_direction";
--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD CONSTRAINT "chk_legal_contracts_direction" CHECK ("direction" in ('purchase', 'sale', 'other'));
--> statement-breakpoint
ALTER TABLE "legal_contracts" DROP CONSTRAINT IF EXISTS "chk_legal_contracts_customer_title_direction";
--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD CONSTRAINT "chk_legal_contracts_customer_title_direction" CHECK (("direction" <> 'sale' and "customer_title_id" is null) or "direction" = 'sale');
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"legal_contracts"'::regclass AND conname = 'chk_legal_contracts_folio_contract_kind') THEN
    ALTER TABLE "legal_contracts" ADD CONSTRAINT "chk_legal_contracts_folio_contract_kind" CHECK ("folio_contract_kind" is null or "folio_contract_kind" in ('purchase', 'sale', 'transport', 'tripartite', 'other'));
  END IF;
END $$;
