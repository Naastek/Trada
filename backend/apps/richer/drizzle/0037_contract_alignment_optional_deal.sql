ALTER TABLE "legal_contracts" ALTER COLUMN "deal_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN IF NOT EXISTS "title" text;
--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN IF NOT EXISTS "document_nature" text;
--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN IF NOT EXISTS "trade_term" text;
--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD COLUMN IF NOT EXISTS "trade_term" text;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"legal_contracts"'::regclass AND conname = 'chk_legal_contracts_document_nature') THEN
    ALTER TABLE "legal_contracts" ADD CONSTRAINT "chk_legal_contracts_document_nature" CHECK ("document_nature" is null or "document_nature" in ('formal', 'framework', 'addendum', 'quotation', 'other'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"legal_contracts"'::regclass AND conname = 'chk_legal_contracts_trade_term') THEN
    ALTER TABLE "legal_contracts" ADD CONSTRAINT "chk_legal_contracts_trade_term" CHECK ("trade_term" is null or "trade_term" in ('EXW', 'FCA', 'FAS', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP'));
  END IF;
END $$;
