ALTER TABLE "legal_contracts" ADD COLUMN "contract_structure" text DEFAULT 'complete' NOT NULL;--> statement-breakpoint
UPDATE "legal_contracts"
SET "contract_structure" = 'framework'
WHERE "currency" IS NULL
   OR "quantity" IS NULL
   OR "unit_price" IS NULL
   OR "tax_basis" IS NULL
   OR "tax_rate" IS NULL
   OR "price_basis" IS NULL
   OR "payment_days" IS NULL
   OR "execution_start_date" IS NULL
   OR "execution_end_date" IS NULL;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD CONSTRAINT "chk_legal_contracts_structure" CHECK ("legal_contracts"."contract_structure" in ('complete', 'framework'));
