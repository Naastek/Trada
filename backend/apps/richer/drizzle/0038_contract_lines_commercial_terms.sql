ALTER TABLE "contract_lines" ADD COLUMN IF NOT EXISTS "tax_basis" text;
--> statement-breakpoint
ALTER TABLE "contract_lines" ADD COLUMN IF NOT EXISTS "trade_term" text;
--> statement-breakpoint
ALTER TABLE "contract_lines" ADD COLUMN IF NOT EXISTS "price_basis" text;
--> statement-breakpoint
ALTER TABLE "contract_lines" ADD COLUMN IF NOT EXISTS "payment_days" integer;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"contract_lines"'::regclass AND conname = 'chk_contract_lines_tax_basis') THEN
    ALTER TABLE "contract_lines" ADD CONSTRAINT "chk_contract_lines_tax_basis" CHECK ("tax_basis" is null or "tax_basis" in ('tax_inclusive', 'tax_exclusive'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"contract_lines"'::regclass AND conname = 'chk_contract_lines_trade_term') THEN
    ALTER TABLE "contract_lines" ADD CONSTRAINT "chk_contract_lines_trade_term" CHECK ("trade_term" is null or "trade_term" in ('EXW', 'FCA', 'FAS', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"contract_lines"'::regclass AND conname = 'chk_contract_lines_price_basis') THEN
    ALTER TABLE "contract_lines" ADD CONSTRAINT "chk_contract_lines_price_basis" CHECK ("price_basis" is null or "price_basis" in ('delivered', 'ex_works'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"contract_lines"'::regclass AND conname = 'chk_contract_lines_payment_days') THEN
    ALTER TABLE "contract_lines" ADD CONSTRAINT "chk_contract_lines_payment_days" CHECK ("payment_days" is null or "payment_days" between 0 and 3650);
  END IF;
END $$;
