ALTER TABLE "contract_lines" ADD COLUMN IF NOT EXISTS "tax_rate" numeric(5, 2);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"contract_lines"'::regclass AND conname = 'chk_contract_lines_tax_rate') THEN
    ALTER TABLE "contract_lines" ADD CONSTRAINT "chk_contract_lines_tax_rate" CHECK ("tax_rate" is null or "tax_rate" between 0 and 100);
  END IF;
END $$;
